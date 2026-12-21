"use client";

// F30 §6.6 — Razorpay Checkout. The script is injected on demand and only once;
// the harness stubs `window.Razorpay` before any network request can happen.

import type { CheckoutOptions } from "./types";

export const RAZORPAY_CHECKOUT_SRC =
  "https://checkout.razorpay.com/v1/checkout.js";

export type RazorpayPaymentResponse = {
  razorpay_payment_id?: string;
  razorpay_signature?: string;
};

export type RazorpayOptions = {
  key: string;
  subscription_id?: string;
  order_id?: string;
  name: string;
  description: string;
  prefill?: { email?: string; name?: string };
  theme?: { color?: string };
  modal?: { ondismiss?: () => void };
  handler?: (response: RazorpayPaymentResponse) => void;
};

type RazorpayInstance = {
  open(): void;
  on?(event: string, handler: (response: unknown) => void): void;
};

type RazorpayConstructor = new (options: RazorpayOptions) => RazorpayInstance;

declare global {
  interface Window {
    Razorpay?: RazorpayConstructor;
  }
}

let scriptLoad: Promise<RazorpayConstructor> | null = null;

/** The app's primary accent token, read at open time. */
export function appAccentColor(): string {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return "#3730ce";
  }
  const value = window
    .getComputedStyle(document.documentElement)
    .getPropertyValue("--primary")
    .trim();
  return /^#[0-9a-fA-F]{3}$|^#[0-9a-fA-F]{6}$/.test(value) ? value : "#3730ce";
}

export function loadRazorpayCheckout(): Promise<RazorpayConstructor> {
  if (typeof window === "undefined") {
    return Promise.reject(
      new Error("Razorpay Checkout is only available in the browser."),
    );
  }
  if (window.Razorpay) return Promise.resolve(window.Razorpay);
  if (scriptLoad) return scriptLoad;

  scriptLoad = new Promise<RazorpayConstructor>((resolve, reject) => {
    const doc = document;
    const existing = doc.querySelector<HTMLScriptElement>(
      'script[data-razorpay-checkout="true"]',
    );
    const script = existing ?? doc.createElement("script");

    const loaded = () => {
      if (window.Razorpay) {
        resolve(window.Razorpay);
        return;
      }
      scriptLoad = null;
      script.remove();
      reject(new Error("Razorpay Checkout did not load."));
    };
    const failed = () => {
      scriptLoad = null;
      script.remove();
      reject(new Error("Razorpay Checkout could not be loaded."));
    };

    script.addEventListener("load", loaded, { once: true });
    script.addEventListener("error", failed, { once: true });
    if (!existing) {
      script.src = RAZORPAY_CHECKOUT_SRC;
      script.async = true;
      script.dataset.razorpayCheckout = "true";
      doc.head.appendChild(script);
    }
  });
  return scriptLoad;
}

export async function openRazorpayCheckout(input: {
  checkout: Extract<CheckoutOptions, { kind: "subscription" | "order" }>;
  color?: string;
  onPayment(payment: { paymentId: string; signature: string }): void;
  onDismiss(): void;
  onFailure?(message: string): void;
}): Promise<void> {
  const Razorpay = await loadRazorpayCheckout();
  const { checkout } = input;
  const options: RazorpayOptions = {
    key: checkout.keyId,
    ...(checkout.kind === "subscription"
      ? { subscription_id: checkout.subscriptionId }
      : { order_id: checkout.orderId }),
    name: "Perceev",
    description: checkout.description,
    prefill: {
      ...(checkout.prefill?.email ? { email: checkout.prefill.email } : {}),
      ...(checkout.prefill?.name ? { name: checkout.prefill.name } : {}),
    },
    theme: { color: input.color ?? appAccentColor() },
    modal: {
      ondismiss: () => input.onDismiss(),
    },
    handler: (response: RazorpayPaymentResponse) => {
      const paymentId = response?.razorpay_payment_id;
      const signature = response?.razorpay_signature;
      if (!paymentId || !signature) {
        input.onFailure?.(
          "The payment details were incomplete. Please try again.",
        );
        return;
      }
      input.onPayment({ paymentId, signature });
    },
  };
  const instance = new Razorpay(options);
  instance.open();
}
