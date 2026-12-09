"use client";

import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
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

type SquareCard = {
  attach(selector: string): Promise<void>;
  tokenize(verificationDetails: {
    billingContact: {
      givenName: string;
      familyName: string;
      email: string;
      phone: string;
      countryCode: string;
    };
    intent: "STORE";
    customerInitiated: true;
    sellerKeyedIn: false;
  }): Promise<{
    status: string;
    token?: string;
    errors?: Array<{ message?: string }>;
  }>;
  destroy(): Promise<void>;
};

type SquarePayments = {
  card(): Promise<SquareCard>;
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
const SQUARE_SDK_URL = "https://web.squarecdn.com/v1/square.js";
const TIME_ZONE = "America/Denver";

let squareSdkPromise: Promise<void> | undefined;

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

function formatTime(value: string, businessDate: string, timeZone: string) {
  const appointment = new Date(value);
  const time = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour: "numeric",
    minute: "2-digit",
  }).format(appointment);

  if (dateStringInTimeZone(appointment, timeZone) === businessDate) return time;

  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(appointment);
}

function businessDateString(date: Date) {
  return dateStringInTimeZone(date, TIME_ZONE);
}

function subscribeToTimeZoneChange(onChange: () => void) {
  window.addEventListener("focus", onChange);
  return () => window.removeEventListener("focus", onChange);
}

function getBrowserTimeZone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || TIME_ZONE;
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
  const displayTimeZone = useSyncExternalStore(
    subscribeToTimeZoneChange,
    getBrowserTimeZone,
    () => TIME_ZONE,
  );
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
  const [confirmed, setConfirmed] = useState("");
  const [today] = useState(() => businessDateString(new Date()));
  const cardElement = useRef<SquareCard | null>(null);

  const selectedService = services.find((service) => service.id === serviceId);
  const availabilityKey = `${serviceId}:${date}`;
  const currentAvailability =
    availabilityResult?.key === availabilityKey ? availabilityResult : null;
  const slots = currentAvailability?.slots ?? [];
  const loadingSlots = Boolean(serviceId && date && !currentAvailability);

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
    if (!selectedSlot || !APPLICATION_ID || !LOCATION_ID) return;
    const applicationId = APPLICATION_ID;
    const locationId = LOCATION_ID;
    let disposed = false;
    let attachedCard: SquareCard | undefined;

    async function setupCard() {
      try {
        setSdkError("");
        await loadSquareSdk();
        if (disposed || !window.Square) return;
        const payments = window.Square.payments(applicationId, locationId);
        attachedCard = await payments.card();
        if (disposed) {
          await attachedCard.destroy();
          return;
        }
        await attachedCard.attach("#square-card-container");
        cardElement.current = attachedCard;
        setCardReady(true);
      } catch (cause) {
        if (!disposed) {
          setSdkError(
            cause instanceof Error
              ? cause.message
              : "Could not prepare Square’s secure card form.",
          );
        }
      }
    }

    void setupCard();
    return () => {
      disposed = true;
      cardElement.current = null;
      setCardReady(false);
      if (attachedCard) void attachedCard.destroy();
    };
  }, [selectedSlot]);

  async function submitBooking(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedService || !selectedSlot || !cardElement.current) {
      setError(
        sdkError ||
          "Choose a service and time, then wait for the secure card form to load.",
      );
      return;
    }

    const formData = new FormData(event.currentTarget);
    setSubmitting(true);
    setError("");
    try {
      const tokenized = await cardElement.current.tokenize({
        billingContact: {
          givenName: String(formData.get("firstName") ?? ""),
          familyName: String(formData.get("lastName") ?? ""),
          email: String(formData.get("email") ?? ""),
          phone: String(formData.get("phone") ?? ""),
          countryCode: "US",
        },
        intent: "STORE",
        customerInitiated: true,
        sellerKeyedIn: false,
      });
      if (tokenized.status !== "OK" || !tokenized.token) {
        throw new Error(
          tokenized.errors?.map((item) => item.message).filter(Boolean).join(" ") ||
            "Please check your card details and try again.",
        );
      }

      const response = await fetch("/api/square/bookings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          attemptId: crypto.randomUUID(),
          serviceVariationId: selectedService.id,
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
          cardOnFileAccepted: formData.get("cardOnFileAccepted") === "on",
          futureCardConsent: formData.get("futureCardConsent") === "on",
        }),
      });
      const result = (await response.json()) as
        | { bookingId: string; startAt: string }
        | { error?: string };
      if (!response.ok || !("bookingId" in result)) {
        throw new Error(
          errorMessage(result, "We couldn’t complete the booking."),
        );
      }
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
            timeZone: displayTimeZone,
            timeZoneName: "short",
          },
        ).format(new Date(result.startAt))}.`,
      );
      setSelectedSlot(null);
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "We couldn’t complete the booking. Please try again.",
      );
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
                        onChange={() => {
                          setServiceId(service.id);
                          setSelectedSlot(null);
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
                Appointment date (business time)
              </label>
              <input
                id="appointment-date"
                type="date"
                min={today}
                value={date}
                onChange={(event) => {
                  setDate(event.target.value);
                  setSelectedSlot(null);
                  setConfirmed("");
                  setError("");
                }}
                className="mt-2 block min-h-12 w-full min-w-0 max-w-full box-border appearance-none rounded-lg border border-[#d9d7cc] bg-[#f8f5ee] px-4 text-base text-[#17201d] scheme-light"
              />
            </div>

            <div className="mt-8">
              <p className="text-sm font-semibold">
                Available times (your local time zone)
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
                      onClick={() => {
                        setSelectedSlot(slot);
                        setConfirmed("");
                        setError("");
                      }}
                      className={`min-h-12 rounded-lg border px-3 text-sm font-semibold transition-colors ${
                        selectedSlot?.startAt === slot.startAt
                          ? "border-[#394438] bg-[#d1d2c2] text-[#17201d]"
                          : "border-[#d9d7cc] bg-[#f8f5ee] text-[#17201d] hover:border-[#9b9d88] active:bg-[#e3e1d6]"
                      }`}
                    >
                      {formatTime(
                        slot.startAt,
                        date,
                        displayTimeZone,
                      )}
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
              <form className="mt-7 space-y-5" onSubmit={submitBooking}>
                <div className="grid gap-4 sm:grid-cols-2">
                  <label className="text-sm font-medium">
                    First name
                    <input
                      name="firstName"
                      autoComplete="given-name"
                      required
                      maxLength={100}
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
                    className="mt-2 min-h-12 w-full rounded-lg border border-[#d9d7cc] bg-[#f8f5ee] px-3 text-[#17201d]"
                  />
                </label>

                <label className="block text-sm font-medium">
                  Note for the therapist (optional)
                  <textarea
                    name="note"
                    rows={2}
                    maxLength={500}
                    className="mt-2 w-full rounded-lg border border-[#d9d7cc] bg-[#f8f5ee] p-3 text-[#17201d]"
                  />
                </label>

                <div>
                  <p className="text-sm font-semibold">Card on file</p>
                  <p className="mt-1 text-sm leading-6 text-[#62665b]">
                    A card is required to book. Square securely collects your
                    card details; your card is not charged now.
                  </p>
                  <div
                    id="square-card-container"
                    className="mt-3 min-h-[48px] rounded-lg border border-[#d9d7cc] bg-[#f8f5ee] p-3"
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

                <div className="space-y-4 rounded-xl border border-[#d9d7cc] bg-[#f8f5ee] p-4 text-sm leading-6 text-[#17201d]">
                  <p>
                    Please cancel or reschedule by 12:00 p.m. Mountain Time on
                    the day before your appointment. A late cancellation may
                    result in a fee of 50% of the service price (
                    {priceLabel({
                      ...selectedService,
                      amount: Math.round(selectedService.amount / 2),
                    })}
                    ).
                  </p>
                  <label className="flex items-start gap-3">
                    <input
                      type="checkbox"
                      name="cancellationPolicyAccepted"
                      required
                      className="mt-1 size-4 accent-[#394438]"
                    />
                    <span>I have read and agree to the cancellation policy.</span>
                  </label>
                  <label className="flex items-start gap-3">
                    <input
                      type="checkbox"
                      name="cardOnFileAccepted"
                      required
                      className="mt-1 size-4 accent-[#394438]"
                    />
                    <span>
                      I authorize Terrapin Massage to securely store this card
                      with Square for this appointment and charge an applicable
                      late-cancellation fee under the policy above.
                    </span>
                  </label>
                  <label className="flex items-start gap-3">
                    <input
                      type="checkbox"
                      name="futureCardConsent"
                      className="mt-1 size-4 accent-[#394438]"
                    />
                    <span>
                      I also authorize this card to be saved for future
                      purchases.
                    </span>
                  </label>
                </div>

                {error && (
                  <p role="alert" className="rounded-lg bg-[#f7e5e2] p-3 text-sm text-[#7d3035]">
                    {error}
                  </p>
                )}

                <button
                  type="submit"
                  disabled={submitting || !!sdkError || !cardReady}
                  className="group flex min-h-14 w-full items-center justify-between rounded-full bg-[#e2a1a6] px-6 text-xs font-semibold tracking-[.12em] text-[#242a23] transition-colors hover:bg-[#f0b8bc] active:bg-[#c8868d] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {submitting
                    ? "SECURELY SUBMITTING…"
                    : `BOOK ${priceLabel(selectedService)}`}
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
