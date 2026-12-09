"use client";

import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type MouseEvent,
} from "react";
import ArrowUpRight from "@/components/ArrowUpRight";

type Service = {
  id: string;
  version: number;
  name: string;
  durationMinutes: number;
  amount: number;
  currency: string;
};

type Slot = {
  startAt: string;
  teamMemberId: string;
  serviceVariationVersion: number;
  durationMinutes: number;
};

type SquareTokenResult = {
  status: string;
  token?: string;
  errors?: Array<{ message?: string }>;
};

type SquareCard = {
  attach(selector: string): Promise<void>;
  tokenize(verificationDetails: {
    amount: string;
    billingContact: {
      givenName: string;
      familyName: string;
      email: string;
      phone: string;
      countryCode: string;
    };
    currencyCode: string;
    intent: "CHARGE_AND_STORE";
    customerInitiated: true;
    sellerKeyedIn: false;
  }): Promise<SquareTokenResult>;
  destroy(): Promise<void>;
};

type SquareWallet = {
  tokenize(): Promise<SquareTokenResult>;
};

type SquareGooglePay = SquareWallet & {
  attach(
    selector: string,
    options: {
      buttonColor: "black" | "white" | "default";
      buttonSizeMode: "fill" | "static";
      buttonType: "long" | "short";
      buttonRadius: number;
      buttonBorderType: "default_border" | "no_border";
    },
  ): Promise<void>;
};

type SquarePaymentRequest = {
  countryCode: string;
  currencyCode: string;
  total: { amount: string; label: string };
};

type SquarePayments = {
  card(): Promise<SquareCard>;
  paymentRequest(request: SquarePaymentRequest): object;
  applePay(request: object): Promise<SquareWallet>;
  googlePay(request: object): Promise<SquareGooglePay>;
};

type CheckoutMethod = "card" | "applePay" | "googlePay";

type PaymentAttempt = {
  id: string;
  method: CheckoutMethod;
  sourceId?: string;
};

type SquareSdk = {
  payments(applicationId: string, locationId: string): SquarePayments;
};

declare global {
  interface Window {
    Square?: SquareSdk;
  }
}

const APPLICATION_ID = process.env.NEXT_PUBLIC_SQUARE_APPLICATION_ID;
const LOCATION_ID = process.env.NEXT_PUBLIC_SQUARE_LOCATION_ID;
const APPLE_PAY_SDK_URL =
  "https://applepay.cdn-apple.com/jsapi/1.latest/apple-pay-sdk.js";
const SQUARE_SDK_URL = "https://web.squarecdn.com/v1/square.js";
const TIME_ZONE = "America/Denver";

let applePaySdkPromise: Promise<void> | undefined;
let squareSdkPromise: Promise<void> | undefined;

function loadApplePaySdk() {
  if ("ApplePaySession" in window) return Promise.resolve();
  if (applePaySdkPromise) return applePaySdkPromise;

  applePaySdkPromise = new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = APPLE_PAY_SDK_URL;
    script.async = true;
    script.crossOrigin = "anonymous";
    script.onload = () => {
      if ("ApplePaySession" in window) resolve();
      else {
        reject(new Error("Apple Pay’s web SDK did not initialize."));
      }
    };
    script.onerror = () =>
      reject(new Error("Could not load Apple Pay’s web SDK."));
    document.head.appendChild(script);
  }).catch((error: unknown) => {
    applePaySdkPromise = undefined;
    throw error;
  });

  return applePaySdkPromise;
}

function loadSquareSdk() {
  if (window.Square) return Promise.resolve();
  if (squareSdkPromise) return squareSdkPromise;

  squareSdkPromise = new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = SQUARE_SDK_URL;
    script.async = true;
    script.onload = () => {
      if (window.Square) resolve();
      else reject(new Error("Square’s secure card form did not load."));
    };
    script.onerror = () =>
      reject(new Error("Could not load Square’s secure card form."));
    document.head.appendChild(script);
  }).catch((error: unknown) => {
    squareSdkPromise = undefined;
    throw error;
  });

  return squareSdkPromise;
}

function priceLabel(service: Service) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: service.currency,
  }).format(service.amount / 100);
}

function dateStringInTimeZone(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  })
    .formatToParts(date)
    .reduce<Record<string, string>>((result, part) => {
      result[part.type] = part.value;
      return result;
    }, {});
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function formatTime(value: string) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: TIME_ZONE,
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(value));
}

function businessDateString(date: Date) {
  return dateStringInTimeZone(date, TIME_ZONE);
}

function errorMessage(data: unknown, fallback: string) {
  if (
    typeof data === "object" &&
    data !== null &&
    "error" in data &&
    typeof data.error === "string"
  ) {
    return data.error;
  }
  return fallback;
}

export default function AppointmentBookingForm() {
  const [services, setServices] = useState<Service[]>([]);
  const [serviceId, setServiceId] = useState("");
  const [date, setDate] = useState(() => businessDateString(new Date()));
  const [availabilityResult, setAvailabilityResult] = useState<{
    key: string;
    slots: Slot[];
    error?: string;
  } | null>(null);
  const [selectedSlot, setSelectedSlot] = useState<Slot | null>(null);
  const [loadingServices, setLoadingServices] = useState(true);
  const [error, setError] = useState("");
  const [sdkError, setSdkError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [cardReady, setCardReady] = useState(false);
  const [applePayReady, setApplePayReady] = useState(false);
  const [googlePayReady, setGooglePayReady] = useState(false);
  const [walletsInitialized, setWalletsInitialized] = useState(false);
  const [paymentNeedsSupport, setPaymentNeedsSupport] = useState(false);
  const [paymentUncertain, setPaymentUncertain] = useState(false);
  const [uncertainPaymentMethod, setUncertainPaymentMethod] =
    useState<CheckoutMethod | null>(null);
  const [confirmed, setConfirmed] = useState("");
  const [today] = useState(() => businessDateString(new Date()));
  const cardElement = useRef<SquareCard | null>(null);
  const applePayElement = useRef<SquareWallet | null>(null);
  const googlePayElement = useRef<SquareGooglePay | null>(null);
  const paymentAttempt = useRef<PaymentAttempt | null>(null);

  const selectedService = services.find((service) => service.id === serviceId);
  const availabilityKey = `${serviceId}:${date}`;
  const currentAvailability =
    availabilityResult?.key === availabilityKey ? availabilityResult : null;
  const slots = currentAvailability?.slots ?? [];
  const loadingSlots = Boolean(serviceId && date && !currentAvailability);
  const formLocked = submitting || paymentNeedsSupport || paymentUncertain;
  const isPaymentMethodDisabled = (method: CheckoutMethod) =>
    submitting ||
    paymentNeedsSupport ||
    (paymentUncertain && uncertainPaymentMethod !== method);
  const preventConsentChange = (event: MouseEvent<HTMLInputElement>) => {
    if (formLocked) event.preventDefault();
  };

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/square/services", { signal: controller.signal })
      .then(async (response) => {
        const data = (await response.json()) as Service[] | { error?: string };
        if (!response.ok || !Array.isArray(data)) {
          throw new Error(errorMessage(data, "Could not load services."));
        }
        setServices(data);
        if (data[0]) setServiceId(data[0].id);
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) {
          setError(
            cause instanceof Error
              ? cause.message
              : "Could not load current services.",
          );
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingServices(false);
      });

    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!serviceId || !date) return;

    const controller = new AbortController();

    fetch(
      `/api/square/availability?serviceVariationId=${encodeURIComponent(serviceId)}&date=${encodeURIComponent(date)}`,
      { signal: controller.signal },
    )
      .then(async (response) => {
        const data = (await response.json()) as Slot[] | { error?: string };
        if (!response.ok || !Array.isArray(data)) {
          throw new Error(errorMessage(data, "Could not load available times."));
        }
        setAvailabilityResult({ key: availabilityKey, slots: data });
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) {
          setAvailabilityResult({
            key: availabilityKey,
            slots: [],
            error:
              cause instanceof Error
                ? cause.message
                : "Could not load available times.",
          });
        }
      })

    return () => controller.abort();
  }, [serviceId, date, availabilityKey]);

  useEffect(() => {
    const service = selectedService;
    if (!selectedSlot || !service || !APPLICATION_ID || !LOCATION_ID) {
      return;
    }
    const applicationId = APPLICATION_ID;
    const locationId = LOCATION_ID;
    const paymentRequestDetails: SquarePaymentRequest = {
      countryCode: "US",
      currencyCode: service.currency,
      total: {
        amount: (service.amount / 100).toFixed(2),
        label: `${service.name} appointment`,
      },
    };
    let disposed = false;
    let attachedCard: SquareCard | undefined;

    async function setupPaymentMethods() {
      const applePaySdkReady = loadApplePaySdk()
        .then(() => true)
        .catch((cause: unknown) => {
          console.info("Apple Pay’s web SDK is unavailable.", cause);
          return false;
        });

      try {
        setSdkError("");
        setCardReady(false);
        setApplePayReady(false);
        setGooglePayReady(false);
        setWalletsInitialized(false);
        await loadSquareSdk();
        if (disposed || !window.Square) return;
        const payments = window.Square.payments(applicationId, locationId);
        const paymentRequest = payments.paymentRequest(paymentRequestDetails);

        attachedCard = await payments.card();
        if (disposed) {
          await attachedCard.destroy();
          return;
        }
        await attachedCard.attach("#square-card-container");
        cardElement.current = attachedCard;
        setCardReady(true);

        try {
          const googlePay = await payments.googlePay(paymentRequest);
          if (disposed) return;
          await googlePay.attach("#square-google-pay-container", {
            buttonColor: "black",
            buttonSizeMode: "fill",
            buttonType: "short",
            buttonRadius: 4,
            buttonBorderType: "no_border",
          });
          googlePayElement.current = googlePay;
          setGooglePayReady(true);
        } catch (cause) {
          console.info(
            "Google Pay is unavailable for this booking session.",
            cause,
          );
        }

        await applePaySdkReady;
        if (disposed) return;
        try {
          const applePay = await payments.applePay(paymentRequest);
          if (!disposed) {
            applePayElement.current = applePay;
            setApplePayReady(true);
          }
        } catch (cause) {
          console.info("Apple Pay is unavailable for this booking session.", cause);
        }
      } catch (cause) {
        if (!disposed) {
          setSdkError(
            cause instanceof Error
              ? cause.message
              : "Could not prepare Square’s secure card form.",
          );
        }
      } finally {
        if (!disposed) setWalletsInitialized(true);
      }
    }

    void setupPaymentMethods();
    return () => {
      disposed = true;
      cardElement.current = null;
      applePayElement.current = null;
      googlePayElement.current = null;
      setCardReady(false);
      setApplePayReady(false);
      setGooglePayReady(false);
      setWalletsInitialized(false);
      document
        .getElementById("square-google-pay-container")
        ?.replaceChildren();
      if (attachedCard) void attachedCard.destroy();
    };
  }, [selectedService, selectedSlot]);

  async function submitBooking(
    event: FormEvent<HTMLFormElement> | MouseEvent<HTMLElement>,
    method: CheckoutMethod,
  ) {
    event.preventDefault();
    if (submitting || paymentNeedsSupport) return;
    const form =
      event.currentTarget instanceof HTMLFormElement
        ? event.currentTarget
        : event.currentTarget.closest("form");
    if (!form?.reportValidity()) return;

    if (!selectedService || !selectedSlot) {
      setError(
        "Choose a service and time before continuing.",
      );
      return;
    }

    const attempt = paymentAttempt.current;
    if (attempt && attempt.method !== method) {
      setError(
        "Please retry with the same payment method, or choose a different appointment time to start over.",
      );
      return;
    }

    const currentAttempt =
      attempt ?? { id: crypto.randomUUID(), method };
    paymentAttempt.current = currentAttempt;
    const formData = new FormData(form);

    let tokenization: Promise<SquareTokenResult>;
    if (currentAttempt.sourceId) {
      tokenization = Promise.resolve({
        status: "OK",
        token: currentAttempt.sourceId,
      });
    } else if (method === "card") {
      const card = cardElement.current;
      if (!card) {
        setError(
          sdkError ||
            "Wait for Square’s secure card form to load, then try again.",
        );
        paymentAttempt.current = null;
        return;
      }
      tokenization = card.tokenize({
        amount: (selectedService.amount / 100).toFixed(2),
        billingContact: {
          givenName: String(formData.get("firstName") ?? ""),
          familyName: String(formData.get("lastName") ?? ""),
          email: String(formData.get("email") ?? ""),
          phone: String(formData.get("phone") ?? ""),
          countryCode: "US",
        },
        currencyCode: selectedService.currency,
        intent: "CHARGE_AND_STORE",
        customerInitiated: true,
        sellerKeyedIn: false,
      });
    } else {
      const wallet =
        method === "applePay"
          ? applePayElement.current
          : googlePayElement.current;
      if (!wallet) {
        setError("This wallet is unavailable. Please pay by card instead.");
        paymentAttempt.current = null;
        return;
      }
      tokenization = wallet.tokenize();
    }

    setSubmitting(true);
    setError("");
    let requestSent = false;
    let serverResolved = false;
    try {
      const tokenized = await tokenization;
      if (tokenized.status !== "OK" || !tokenized.token) {
        throw new Error(
          tokenized.errors?.map((item) => item.message).filter(Boolean).join(" ") ||
            "Please check your card details and try again.",
        );
      }
      currentAttempt.sourceId = tokenized.token;

      requestSent = true;
      const response = await fetch("/api/square/bookings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          attemptId: currentAttempt.id,
          checkoutMethod: method,
          serviceVariationId: selectedService.id,
          expectedAmount: selectedService.amount,
          expectedCurrency: selectedService.currency,
          date,
          startAt: selectedSlot.startAt,
          teamMemberId: selectedSlot.teamMemberId,
          sourceId: tokenized.token,
          firstName: formData.get("firstName"),
          lastName: formData.get("lastName"),
          email: formData.get("email"),
          phone: formData.get("phone"),
          note: formData.get("note"),
          cancellationPolicyAccepted:
            formData.get("cancellationPolicyAccepted") === "on",
          paymentTermsAccepted:
            formData.get("paymentTermsAccepted") === "on",
        }),
      });
      const result = (await response.json()) as
        | {
            bookingId: string;
            startAt: string;
            walletPayment: boolean;
          }
        | {
            error?: string;
            paymentState?:
              | "not_charged"
              | "refunded"
              | "refund_pending"
              | "unknown";
            retrySameAttempt?: boolean;
          };
      serverResolved = true;
      if (!response.ok || !("bookingId" in result)) {
        if ("retrySameAttempt" in result && result.retrySameAttempt) {
          setPaymentUncertain(true);
          setUncertainPaymentMethod(method);
        } else if (
          "paymentState" in result &&
          (result.paymentState === "unknown" ||
            result.paymentState === "refund_pending")
        ) {
          setPaymentNeedsSupport(true);
        } else {
          paymentAttempt.current = null;
          setPaymentUncertain(false);
          setUncertainPaymentMethod(null);
        }
        throw new Error(
          errorMessage(result, "We couldn’t complete the booking."),
        );
      }
      paymentAttempt.current = null;
      setPaymentUncertain(false);
      setUncertainPaymentMethod(null);
      setConfirmed(
        `Your ${selectedService.name} appointment is confirmed for ${new Intl.DateTimeFormat(
          "en-US",
          {
            weekday: "long",
            year: "numeric",
            month: "long",
            day: "numeric",
            hour: "numeric",
            minute: "2-digit",
            timeZone: TIME_ZONE,
            timeZoneName: "short",
          },
        ).format(new Date(result.startAt))}. Payment of ${priceLabel(
          selectedService,
        )} was processed.${
          result.walletPayment
            ? " Your wallet was not saved; any applicable late-cancellation fee will be invoiced separately."
            : ""
        }`,
      );
      setSelectedSlot(null);
    } catch (cause) {
      if (requestSent && !serverResolved) {
        setPaymentUncertain(true);
        setUncertainPaymentMethod(method);
        setError(
          "We couldn’t confirm whether your payment or booking completed. Retry with the same payment method; don’t start a different booking. Contact Terrapin Massage if the issue continues.",
        );
      } else {
        if (!requestSent) paymentAttempt.current = null;
        setError(
          cause instanceof Error
            ? cause.message
            : "We couldn’t complete the booking. Please try again.",
        );
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="w-full rounded-2xl border border-[#f7f0e4]/30 bg-[#101a13]/35 p-5 text-[#f7f0e4] shadow-[0_24px_70px_rgba(5,12,7,.28)] backdrop-blur-xl sm:p-8 lg:p-10">
      {confirmed ? (
        <div
          role="status"
          className="mx-auto max-w-2xl rounded-xl border border-[#f7f0e4]/30 bg-[#101a13]/35 p-8 text-center backdrop-blur-xl"
        >
          <p className="text-xs font-semibold uppercase tracking-[.2em] text-[#e2a1a6]">
            You&apos;re booked
          </p>
          <h3 className="mt-4 font-serif text-4xl">Thank you.</h3>
          <p className="mt-4 leading-7">{confirmed}</p>
          <p className="mt-3 text-sm text-[#f7f0e4]/70">
            Square will send your appointment confirmation to your email.
          </p>
        </div>
      ) : (
        <div className="mx-auto grid max-w-[1180px] gap-10 lg:grid-cols-[1.05fr_.95fr] lg:gap-14">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[.2em] text-[#e2a1a6]">
              01 / Choose your session
            </p>
            <h3 className="mt-3 font-serif text-4xl leading-none sm:text-5xl">
              Find a time for you.
            </h3>

            {loadingServices ? (
              <p className="mt-8 text-sm text-[#f7f0e4]/70">Loading services…</p>
            ) : services.length === 0 ? (
              <p className="mt-8 text-sm text-[#f7f0e4]/70">
                No bookable services were returned by Square.
              </p>
            ) : (
              <fieldset className="mt-8">
                <legend className="mb-3 text-sm font-semibold">Service</legend>
                <div className="grid gap-2">
                  {services.map((service) => (
                    <label
                      key={service.id}
                      className={`flex cursor-pointer items-center justify-between gap-4 rounded-xl border p-4 transition-colors ${
                        serviceId === service.id
                          ? "border-[#394438] bg-[#d1d2c2] text-[#17201d]"
                          : "border-[#d9d7cc] bg-[#f8f5ee] text-[#17201d] hover:border-[#9b9d88] active:bg-[#e3e1d6]"
                      }`}
                    >
                      <input
                        type="radio"
                        name="service"
                        value={service.id}
                        checked={serviceId === service.id}
                        disabled={paymentNeedsSupport || paymentUncertain}
                        onChange={() => {
                          setServiceId(service.id);
                          setSelectedSlot(null);
                          paymentAttempt.current = null;
                          setConfirmed("");
                          setError("");
                        }}
                        className="sr-only"
                      />
                      <span>
                        <span className="block font-semibold">{service.name}</span>
                        <span className="mt-1 block text-sm text-[#62665b]">
                          {service.durationMinutes} min
                        </span>
                      </span>
                      <span className="shrink-0 font-semibold">
                        {priceLabel(service)}
                      </span>
                    </label>
                  ))}
                </div>
              </fieldset>
            )}

            <div className="mt-8 min-w-0">
              <label htmlFor="appointment-date" className="text-sm font-semibold">
                Date (Mountain Time)
              </label>
              <input
                id="appointment-date"
                type="date"
                min={today}
                value={date}
                disabled={paymentNeedsSupport || paymentUncertain}
                onChange={(event) => {
                  setDate(event.target.value);
                  setSelectedSlot(null);
                  paymentAttempt.current = null;
                  setConfirmed("");
                  setError("");
                }}
                className="mt-2 block h-12 w-full min-w-0 max-w-full box-border appearance-none rounded-lg border border-[#d9d7cc] bg-[#f8f5ee] px-4 py-0 text-base leading-[48px] text-[#17201d] scheme-light"
              />
            </div>

            <div className="mt-8">
              <p className="text-sm font-semibold">
                Available times (Mountain Time)
              </p>
              {loadingSlots ? (
                <p className="mt-3 text-sm text-[#f7f0e4]/70">Checking Square…</p>
              ) : currentAvailability?.error ? (
                <p role="alert" className="mt-3 text-sm text-[#8b3d42]">
                  {currentAvailability.error}
                </p>
              ) : slots.length === 0 ? (
                <p className="mt-3 text-sm text-[#f7f0e4]/70">
                  No available times for this date. Try another day.
                </p>
              ) : (
                <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
                  {slots.map((slot) => (
                    <button
                      key={`${slot.startAt}-${slot.teamMemberId}`}
                      type="button"
                      aria-pressed={selectedSlot?.startAt === slot.startAt}
                      disabled={paymentNeedsSupport || paymentUncertain}
                      onClick={() => {
                        setSelectedSlot(slot);
                        paymentAttempt.current = null;
                        setConfirmed("");
                        setError("");
                      }}
                      className={`min-h-12 rounded-lg border px-3 text-sm font-semibold transition-colors ${
                        selectedSlot?.startAt === slot.startAt
                          ? "border-[#394438] bg-[#d1d2c2] text-[#17201d]"
                          : "border-[#d9d7cc] bg-[#f8f5ee] text-[#17201d] hover:border-[#9b9d88] active:bg-[#e3e1d6]"
                      }`}
                    >
                      {formatTime(slot.startAt)}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className="lg:border-l lg:border-[#f7f0e4]/25 lg:pl-10">
            <p className="text-xs font-semibold uppercase tracking-[.2em] text-[#e2a1a6]">
              02 / Your details
            </p>
            <h3 className="mt-3 font-serif text-4xl leading-none sm:text-5xl">
              {selectedSlot ? "Complete your booking." : "Choose a time to continue."}
            </h3>

            {selectedSlot && selectedService && (
              <form
                className="mt-7 space-y-5"
                onSubmit={(event) => void submitBooking(event, "card")}
              >
                <div className="grid gap-4 sm:grid-cols-2">
                  <label className="text-sm font-medium">
                    First name
                    <input
                      name="firstName"
                      autoComplete="given-name"
                      required
                      maxLength={100}
                      readOnly={formLocked}
                      className="mt-2 min-h-12 w-full rounded-lg border border-[#d9d7cc] bg-[#f8f5ee] px-3 text-[#17201d]"
                    />
                  </label>
                  <label className="text-sm font-medium">
                    Last name
                    <input
                      name="lastName"
                      autoComplete="family-name"
                      required
                      maxLength={100}
                      readOnly={formLocked}
                      className="mt-2 min-h-12 w-full rounded-lg border border-[#d9d7cc] bg-[#f8f5ee] px-3 text-[#17201d]"
                    />
                  </label>
                </div>

                <label className="block text-sm font-medium">
                  Email
                  <input
                    name="email"
                    type="email"
                    autoComplete="email"
                    required
                    maxLength={254}
                    readOnly={formLocked}
                    className="mt-2 min-h-12 w-full rounded-lg border border-[#d9d7cc] bg-[#f8f5ee] px-3 text-[#17201d]"
                  />
                </label>

                <label className="block text-sm font-medium">
                  Phone
                  <input
                    name="phone"
                    type="tel"
                    autoComplete="tel"
                    required
                    maxLength={32}
                    placeholder="+1 (307) 555-0123"
                    readOnly={formLocked}
                    className="mt-2 min-h-12 w-full rounded-lg border border-[#d9d7cc] bg-[#f8f5ee] px-3 text-[#17201d]"
                  />
                </label>

                <label className="block text-sm font-medium">
                  Note for the therapist (optional)
                  <textarea
                    name="note"
                    rows={2}
                    maxLength={500}
                    readOnly={formLocked}
                    className="mt-2 w-full rounded-lg border border-[#d9d7cc] bg-[#f8f5ee] p-3 text-[#17201d]"
                  />
                </label>

                <div className="space-y-4 rounded-xl border border-[#d9d7cc] bg-[#f8f5ee] p-4 text-sm leading-6 text-[#17201d]">
                  <p>
                    Please cancel or reschedule by 12:00 p.m. Mountain Time on
                    the day before your appointment. A late cancellation may
                    result in an additional fee of 50% of the service price (
                    {priceLabel({
                      ...selectedService,
                      amount: Math.round(selectedService.amount / 2),
                    })}
                    ), in addition to the full service price charged at booking.
                  </p>
                  <label className="flex items-start gap-3">
                    <input
                      type="checkbox"
                      name="cancellationPolicyAccepted"
                      required
                      onClick={preventConsentChange}
                      className="mt-1 size-4 shrink-0 accent-[#394438]"
                    />
                    <span>I have read and agree to the cancellation policy.</span>
                  </label>
                  <label className="flex items-start gap-3">
                    <input
                      type="checkbox"
                      name="paymentTermsAccepted"
                      required
                      onClick={preventConsentChange}
                      className="mt-1 size-4 shrink-0 accent-[#394438]"
                    />
                    <span>
                      I authorize the full service price to be charged now. If
                      a late-cancellation fee applies, I authorize an
                      additional charge of 50% of the service price. If I pay
                      by entering a card, this may be charged to the card saved
                      for this appointment. If I pay with Apple Pay or Google
                      Pay, I understand the wallet is not saved and the fee
                      will be invoiced separately.
                    </span>
                  </label>
                </div>

                <div className="space-y-2 rounded-xl border border-[#d9d7cc] bg-[#f8f5ee] p-4 text-sm leading-6 text-[#17201d]">
                  <div>
                    <p className="font-semibold">Pay securely with Square</p>
                    <p className="mt-1 text-[#62665b]">
                      The full service price of {priceLabel(selectedService)} will
                      be charged when you book. Card-entry payments are saved
                      securely with Square for this appointment. Apple Pay and
                      Google Pay are not saved.
                    </p>
                    <div
                      id="square-card-container"
                      className={`mt-3 -mb-9 min-h-[48px] ${
                        paymentUncertain ? "pointer-events-none opacity-50" : ""
                      }`}
                    />
                    {sdkError && (
                      <p role="alert" className="mt-2 text-sm text-[#8b3d42]">
                        {sdkError}
                      </p>
                    )}
                    {!APPLICATION_ID || !LOCATION_ID ? (
                      <p role="alert" className="mt-2 text-sm text-[#8b3d42]">
                        Square&apos;s public application settings are missing.
                      </p>
                    ) : null}
                  </div>

                  <div className="space-y-2">
                    {applePayReady || googlePayReady ? (
                      <p className="text-center text-xs font-semibold uppercase tracking-[.12em] text-[#62665b]">
                        Or pay with
                      </p>
                    ) : !walletsInitialized ? (
                      <p className="text-center text-xs text-[#62665b]">
                        Preparing wallet payment options…
                      </p>
                    ) : null}
                    <div
                      className={`grid gap-2 ${
                        walletsInitialized && !applePayReady && !googlePayReady
                          ? "hidden"
                          : applePayReady && googlePayReady
                            ? "grid-cols-1 min-[360px]:grid-cols-2"
                            : "grid-cols-1"
                      }`}
                    >
                      {applePayReady && (
                        <button
                          type="button"
                          aria-label={`Pay ${priceLabel(selectedService)} with Apple Pay`}
                          disabled={isPaymentMethodDisabled("applePay")}
                          onClick={(event) =>
                            void submitBooking(event, "applePay")
                          }
                          className="apple-pay-button h-10 w-full min-w-0 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          <span className="inline-flex items-center gap-1.5">
                            <svg
                              aria-hidden="true"
                              className="size-4"
                              viewBox="0 0 24 24"
                              fill="currentColor"
                            >
                              <path d="M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701" />
                            </svg>
                            Pay
                          </span>
                        </button>
                      )}
                      <div
                        id="square-google-pay-container"
                        onClick={(event) =>
                          void submitBooking(event, "googlePay")
                        }
                        className={`h-10 w-full min-w-0 ${
                          walletsInitialized && !googlePayReady ? "hidden" : ""
                        } ${
                          isPaymentMethodDisabled("googlePay")
                            ? "pointer-events-none opacity-50"
                            : ""
                        }`}
                        aria-disabled={isPaymentMethodDisabled("googlePay")}
                      />
                    </div>
                  </div>
                </div>

                {error && (
                  <p role="alert" className="rounded-lg bg-[#f7e5e2] p-3 text-sm text-[#7d3035]">
                    {error}
                  </p>
                )}

                <button
                  type="submit"
                  disabled={
                    isPaymentMethodDisabled("card") ||
                    !!sdkError ||
                    !cardReady
                  }
                  className="group flex min-h-14 w-full items-center justify-between rounded-full bg-[#e2a1a6] px-6 text-xs font-semibold tracking-[.12em] text-[#242a23] transition-colors hover:bg-[#f0b8bc] active:bg-[#c8868d] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {submitting
                    ? "PROCESSING PAYMENT…"
                    : `PAY ${priceLabel(selectedService)} & BOOK`}
                  <ArrowUpRight />
                </button>
                <p className="text-center text-xs text-[#f7f0e4]/70">
                  Your card information is handled securely by Square.
                </p>
              </form>
            )}
          </div>
        </div>
      )}

      {!confirmed && error && !selectedSlot && (
        <p role="alert" className="mx-auto mt-6 max-w-[1180px] text-sm text-[#7d3035]">
          {error}
        </p>
      )}
    </div>
  );
}
