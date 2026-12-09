import {
  getAvailableSlots,
  getServiceVariations,
  getSquareConfig,
  isUuid,
  parseSquareError,
  squareIdempotencyKey,
  squareRequest,
  validCalendarDate,
} from "@/lib/square";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type BookingRequest = {
  attemptId?: unknown;
  checkoutMethod?: unknown;
  serviceVariationId?: unknown;
  expectedAmount?: unknown;
  expectedCurrency?: unknown;
  date?: unknown;
  startAt?: unknown;
  teamMemberId?: unknown;
  sourceId?: unknown;
  firstName?: unknown;
  lastName?: unknown;
  email?: unknown;
  phone?: unknown;
  note?: unknown;
  cancellationPolicyAccepted?: unknown;
  paymentTermsAccepted?: unknown;
  futureCardConsent?: unknown;
};

type SquareCustomer = { id: string };
type SquareCard = { id: string };
type SquarePayment = {
  id: string;
  status?: string;
  source_type?: string;
  refunded_money?: { amount?: number };
};
type SquareRefund = { id?: string; status?: string };
type SquareBooking = {
  id: string;
  version?: number;
  status?: string;
  start_at?: string;
};

type CheckoutMethod = "card" | "applePay" | "googlePay";

function isSameOrigin(request: Request) {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  const forwardedHost = request.headers.get("x-forwarded-host");
  const requestHost =
    forwardedHost?.split(",")[0].trim() ||
    request.headers.get("host") ||
    new URL(request.url).host;

  try {
    return new URL(origin).host === requestHost;
  } catch {
    return false;
  }
}

function cleanText(value: unknown, maxLength: number) {
  return typeof value === "string" ? value.trim().slice(0, maxLength) : "";
}

function isCheckoutMethod(value: unknown): value is CheckoutMethod {
  return value === "card" || value === "applePay" || value === "googlePay";
}

function normalizePhone(value: string) {
  const digits = value.replace(/\D/g, "");
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  if (value.trim().startsWith("+") && digits.length >= 9 && digits.length <= 15) {
    return `+${digits}`;
  }
  return "";
}

async function findOrCreateCustomer(input: {
  attemptId: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
}) {
  const search = await squareRequest<{ customers?: SquareCustomer[] }>(
    "customers/search",
    {
      method: "POST",
      body: JSON.stringify({
        query: {
          filter: { email_address: { exact: input.email } },
        },
        limit: 1,
      }),
    },
  );
  const existing = search.customers?.[0];
  if (existing?.id) return existing.id;

  const created = await squareRequest<{ customer?: SquareCustomer }>(
    "customers",
    {
      method: "POST",
      body: JSON.stringify({
        idempotency_key: squareIdempotencyKey(input.attemptId, "customer"),
        given_name: input.firstName,
        family_name: input.lastName,
        email_address: input.email,
        phone_number: input.phone,
      }),
    },
  );
  if (!created.customer?.id) {
    throw new Error("Square did not return a customer ID.");
  }
  return created.customer.id;
}

export async function POST(request: Request) {
  if (!isSameOrigin(request)) {
    return Response.json({ error: "Request could not be verified." }, { status: 403 });
  }

  let input: BookingRequest;
  try {
    input = (await request.json()) as BookingRequest;
  } catch {
    return Response.json({ error: "Invalid booking request." }, { status: 400 });
  }

  const attemptId = input.attemptId;
  const checkoutMethod = input.checkoutMethod;
  const serviceVariationId = cleanText(input.serviceVariationId, 100);
  const date = input.date;
  const startAt = cleanText(input.startAt, 64);
  const teamMemberId = cleanText(input.teamMemberId, 100);
  const sourceId = cleanText(input.sourceId, 500);
  const firstName = cleanText(input.firstName, 100);
  const lastName = cleanText(input.lastName, 100);
  const email = cleanText(input.email, 254).toLowerCase();
  const phoneInput = cleanText(input.phone, 32);
  const phone = normalizePhone(phoneInput);
  const note = cleanText(input.note, 500);

  if (
    !isUuid(attemptId) ||
    !isCheckoutMethod(checkoutMethod) ||
    !serviceVariationId ||
    typeof input.expectedAmount !== "number" ||
    !Number.isSafeInteger(input.expectedAmount) ||
    typeof input.expectedCurrency !== "string" ||
    !input.expectedCurrency ||
    !validCalendarDate(date) ||
    !startAt ||
    Number.isNaN(Date.parse(startAt)) ||
    !teamMemberId ||
    !sourceId ||
    !firstName ||
    !lastName ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
    !phone ||
    input.cancellationPolicyAccepted !== true ||
    input.paymentTermsAccepted !== true ||
    typeof input.futureCardConsent !== "boolean" ||
    (checkoutMethod !== "card" && input.futureCardConsent)
  ) {
    return Response.json(
      { error: "Complete the required booking details and permissions." },
      { status: 400 },
    );
  }

  let paymentId: string | undefined;
  let cardId: string | undefined;
  let bookingId: string | undefined;
  let bookingVersion: number | undefined;
  let chargedAmount: number | undefined;
  let chargedCurrency: string | undefined;
  let bookingRequestStarted = false;
  let paymentRequestStarted = false;

  try {
    const config = getSquareConfig();
    const services = await getServiceVariations();
    const service = services.find((item) => item.id === serviceVariationId);
    if (!service) {
      return Response.json(
        { error: "That service is no longer available. Please choose another." },
        { status: 409 },
      );
    }
    if (
      input.expectedAmount !== service.amount ||
      input.expectedCurrency !== service.currency
    ) {
      return Response.json(
        {
          error:
            "The service price has changed. Please refresh the page and review the updated price before booking.",
        },
        { status: 409 },
      );
    }
    chargedAmount = service.amount;
    chargedCurrency = service.currency;

    const availableSlots = await getAvailableSlots(serviceVariationId, date);
    const slot = availableSlots.find(
      (item) =>
        item.startAt === startAt && item.teamMemberId === teamMemberId,
    );
    if (!slot) {
      return Response.json(
        { error: "That time is no longer available. Please choose another." },
        { status: 409 },
      );
    }

    const customerId = await findOrCreateCustomer({
      attemptId,
      firstName,
      lastName,
      email,
      phone,
    });

    const consentNote = [
      `Customer accepted the cancellation policy and authorized the full service price charge at booking at ${new Date().toISOString()}.`,
      "An applicable late-cancellation fee is an additional 50% of the service price; card payments may be charged to the saved card, while Apple Pay and Google Pay are not saved and the fee will be invoiced separately.",
      `Future purchases card consent: ${input.futureCardConsent ? "yes" : "no"}.`,
      note ? `Customer note: ${note}` : "",
    ]
      .filter(Boolean)
      .join(" ");

    bookingRequestStarted = true;
    const bookingResult = await squareRequest<{ booking?: SquareBooking }>(
      "bookings",
      {
        method: "POST",
        body: JSON.stringify({
          idempotency_key: squareIdempotencyKey(attemptId, "booking"),
          booking: {
            start_at: slot.startAt,
            location_id: config.locationId,
            customer_id: customerId,
            seller_note: consentNote,
            appointment_segments: [
              {
                duration_minutes: service.durationMinutes,
                service_variation_id: service.id,
                service_variation_version: service.version,
                team_member_id: slot.teamMemberId,
              },
            ],
          },
        }),
      },
    );
    bookingId = bookingResult.booking?.id;
    bookingVersion = bookingResult.booking?.version;
    if (!bookingId) {
      throw new Error("Square did not return a booking confirmation.");
    }
    if (
      bookingResult.booking?.status === "CANCELLED" ||
      bookingResult.booking?.status === "DECLINED"
    ) {
      return Response.json(
        {
          error:
            "This appointment is no longer active. Please choose another time.",
          paymentState: "not_charged",
        },
        { status: 409 },
      );
    }

    paymentRequestStarted = true;
    const paymentResult = await squareRequest<{ payment?: SquarePayment }>(
      "payments",
      {
        method: "POST",
        body: JSON.stringify({
          idempotency_key: squareIdempotencyKey(attemptId, "payment"),
          source_id: sourceId,
          amount_money: {
            amount: service.amount,
            currency: service.currency,
          },
          location_id: config.locationId,
          customer_id: customerId,
          reference_id: bookingId,
          buyer_email_address: email,
          autocomplete: true,
          customer_details: {
            customer_initiated: true,
            seller_keyed_in: false,
          },
        }),
      },
    );
    paymentId = paymentResult.payment?.id;
    if (!paymentId) throw new Error("Square did not return a payment ID.");
    const paymentDetails = await squareRequest<{ payment?: SquarePayment }>(
      `payments/${encodeURIComponent(paymentId)}`,
    );
    if (paymentDetails.payment?.status !== "COMPLETED") {
      throw new Error("Square did not complete the payment.");
    }
    if ((paymentDetails.payment.refunded_money?.amount ?? 0) > 0) {
      throw new Error("This payment was already refunded.");
    }

    const walletPayment = checkoutMethod !== "card";
    const paymentSourceType = paymentDetails.payment.source_type;
    if (
      (walletPayment &&
        paymentSourceType !== "CARD" &&
        paymentSourceType !== "WALLET") ||
      (!walletPayment && paymentSourceType !== "CARD")
    ) {
      throw new Error("Square returned an unsupported payment source.");
    }

    if (!walletPayment) {
      const cardResult = await squareRequest<{ card?: SquareCard }>("cards", {
        method: "POST",
        body: JSON.stringify({
          idempotency_key: squareIdempotencyKey(attemptId, "card"),
          source_id: paymentId,
          card: {
            customer_id: customerId,
            cardholder_name: `${firstName} ${lastName}`,
          },
        }),
      });
      cardId = cardResult.card?.id;
      if (!cardId) throw new Error("Square did not return a saved card ID.");
    }

    return Response.json(
      {
        bookingId,
        startAt: bookingResult.booking?.start_at ?? slot.startAt,
        walletPayment,
      },
      { status: 201, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    const squareError = parseSquareError(error);
    const squareOutcomeAmbiguous =
      !squareError || squareError.status >= 500;
    const bookingOutcomeAmbiguous =
      bookingRequestStarted &&
      !bookingId &&
      !paymentRequestStarted &&
      squareOutcomeAmbiguous;
    const paymentOutcomeAmbiguous =
      paymentRequestStarted && !paymentId && squareOutcomeAmbiguous;
    const retrySameAttempt =
      bookingOutcomeAmbiguous || paymentOutcomeAmbiguous;
    let paymentState:
      | "not_charged"
      | "refunded"
      | "refund_pending"
      | "unknown" =
      paymentRequestStarted && squareOutcomeAmbiguous
        ? "unknown"
        : "not_charged";
    let bookingCleanupFailed = false;

    if (cardId) {
      try {
        await squareRequest(`cards/${encodeURIComponent(cardId)}`, {
          method: "DELETE",
        });
      } catch (cleanupError) {
        console.error(
          "Unable to remove card after failed booking",
          parseSquareError(cleanupError) ?? cleanupError,
        );
      }
    }

    if (paymentId) {
      paymentState = "unknown";
      if (chargedAmount === undefined || !chargedCurrency) {
        console.error("Payment refund is missing the original amount", {
          paymentId,
        });
      } else {
        try {
          const refundResult = await squareRequest<{ refund?: SquareRefund }>(
            "refunds",
            {
              method: "POST",
              body: JSON.stringify({
                idempotency_key: squareIdempotencyKey(attemptId, "refund"),
                payment_id: paymentId,
                amount_money: {
                  amount: chargedAmount,
                  currency: chargedCurrency,
                },
                reason: "Appointment booking could not be completed",
              }),
            },
          );
          if (
            refundResult.refund?.id &&
            refundResult.refund.status === "COMPLETED"
          ) {
            paymentState = "refunded";
          } else if (
            refundResult.refund?.id &&
            refundResult.refund.status === "PENDING"
          ) {
            paymentState = "refund_pending";
          }
        } catch (refundError) {
          console.error(
            "Unable to refund payment after failed booking",
            parseSquareError(refundError) ?? refundError,
          );
        }
      }
    }

    if (bookingId && !paymentOutcomeAmbiguous) {
      try {
        await squareRequest(
          `bookings/${encodeURIComponent(bookingId)}/cancel`,
          {
            method: "POST",
            body: JSON.stringify({
              idempotency_key: squareIdempotencyKey(attemptId, "cancel"),
              ...(bookingVersion !== undefined
                ? { booking_version: bookingVersion }
                : {}),
            }),
          },
        );
      } catch (cleanupError) {
        bookingCleanupFailed = true;
        console.error(
          "Unable to cancel appointment after failed payment",
          parseSquareError(cleanupError) ?? cleanupError,
        );
      }
    }

    console.error("Unable to complete Square booking", squareError ?? error);
    const squareCode = squareError?.codes[0];
    const squareDetail = squareError?.details[0];
    const errorMessage =
      retrySameAttempt
        ? bookingOutcomeAmbiguous
          ? "We couldn’t confirm whether the appointment request completed. No payment was attempted; retry the same payment method to safely reconcile it."
          : "We couldn’t confirm whether the payment completed. Retry the same payment method to safely reconcile it before starting another booking."
        : bookingCleanupFailed
        ? paymentState === "refunded"
          ? "Your payment was refunded, but we couldn’t confirm the appointment cancellation. Contact Terrapin Massage before booking again."
            : paymentState === "refund_pending"
              ? "Square has a refund pending, but we couldn’t confirm the appointment cancellation. Don’t retry; contact Terrapin Massage."
          : paymentState === "unknown"
            ? "We couldn’t verify your payment status or confirm the appointment cancellation. Do not retry; contact Terrapin Massage."
            : "No payment was taken, but we couldn’t confirm the appointment cancellation. Contact Terrapin Massage before booking again."
        : paymentState === "refunded"
        ? "We couldn’t confirm the appointment, so the payment was refunded. Please try booking again."
          : paymentState === "refund_pending"
            ? "Square shows your refund as pending. Don’t retry this booking while the refund is pending; check Square for updates."
        : paymentState === "unknown"
          ? paymentId
            ? "We couldn’t confirm the appointment or verify the refund. Do not retry yet; contact Terrapin Massage to confirm the payment and refund."
            : "We couldn’t verify the payment status. Do not retry yet; contact Terrapin Massage to confirm whether a charge went through."
          : squareCode && squareDetail
            ? `We couldn’t complete the booking. Square returned ${squareCode}: ${squareDetail}`
            : squareCode
              ? `We couldn’t complete the booking. Square returned ${squareCode}. Please try again or contact Terrapin Massage.`
              : "We couldn’t complete the booking. No appointment was confirmed. Please try again or contact Terrapin Massage.";
    return Response.json(
      {
        error: errorMessage,
        paymentState: bookingCleanupFailed ? "unknown" : paymentState,
        retrySameAttempt,
      },
      { status: 502 },
    );
  }
}
