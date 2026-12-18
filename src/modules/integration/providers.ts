import type { IntegrationProvider } from "../../models/Integration";

export interface CredentialField {
  key: string;
  label: string;
  /** secret fields are encrypted, masked in responses, and never echoed back. */
  secret: boolean;
  required: boolean;
  help?: string;
}

export interface SetupStep {
  title: string;
  /** Written for the person doing it, in the order they'll do it. */
  detail: string;
  /** Opened in a new tab beside the instruction, where there's an obvious place to go. */
  link?: { label: string; url: string };
}

export interface ProviderSpec {
  provider: IntegrationProvider;
  label: string;
  /** Lead.source value written for leads captured through this provider. */
  leadSource: string;
  /** Path segment of the inbound webhook, after /api/v1/webhooks. */
  webhookPath: (token: string) => string;
  credentialFields: CredentialField[];
  configFields: CredentialField[];
  /** Sensible starting map of lead field -> source payload path; editable per org. */
  defaultFieldMapping: Record<string, string>;
  setupHint: string;
  /**
   * Providers where the organization signs in with their own account rather than pasting a
   * long-lived token. These get a purpose-built screen instead of the generic credential form.
   */
  oauth?: boolean;
  /** Shown as a numbered guide on that screen. */
  setupSteps?: SetupStep[];
}

/**
 * Portals (99acres/MagicBricks/Housing/NoBroker) have no uniform public API — each pushes
 * leads to a URL registered under your commercial contract, and payload shapes vary by
 * contract. They share one adapter driven entirely by fieldMapping, so an unexpected
 * payload is fixed by editing the mapping rather than shipping code.
 */
const PORTAL_MAPPING = {
  firstName: "name",
  phone: "phone",
  email: "email",
  sourceDetail: "project",
  notes: "message",
};

function portalSpec(provider: IntegrationProvider, label: string, mapping = PORTAL_MAPPING): ProviderSpec {
  return {
    provider,
    label,
    leadSource: provider,
    webhookPath: (token) => `/webhooks/portal/${provider}/${token}`,
    credentialFields: [
      {
        key: "sharedSecret",
        label: "Shared secret",
        secret: true,
        required: false,
        help: "Optional. If set, the portal must send it as the X-Portal-Secret header.",
      },
    ],
    configFields: [],
    defaultFieldMapping: mapping,
    setupHint: `Give ${label} this webhook URL as your lead-delivery endpoint, then send one test lead and check the Events tab to confirm the field mapping matches their payload.`,
  };
}

export const PROVIDER_SPECS: Record<IntegrationProvider, ProviderSpec> = {
  meta: {
    provider: "meta",
    label: "Meta Lead Ads",
    leadSource: "facebook",
    webhookPath: (token) => `/webhooks/meta/${token}`,
    oauth: true,
    // Registering the app is the org's own act: they own the app, the page, and the data
    // relationship with Meta. We only drive the handshake with the app they created.
    credentialFields: [
      {
        key: "appId",
        label: "App ID",
        secret: false,
        required: true,
        help: "From your Meta app's Settings → Basic page.",
      },
      {
        key: "appSecret",
        label: "App secret",
        secret: true,
        required: true,
        help: "Also on Settings → Basic, behind the Show button. Signs your webhook deliveries.",
      },
    ],
    configFields: [],
    // Several candidates per field, first match wins. Meta is not consistent with itself —
    // `phone_number` on some forms, `phone` on others — and a single key silently fails every
    // lead from the other kind of form.
    defaultFieldMapping: {
      firstName: "full_name, first_name, name",
      lastName: "last_name",
      phone: "phone_number, phone, mobile_number, mobile, whatsapp_number",
      email: "email, email_address, work_email",
    },
    setupHint:
      "Create a Meta app for your business, paste its App ID and Secret below, then sign in with Facebook and choose your page.",
    setupSteps: [
      {
        title: "Create a Meta app",
        detail:
          "Go to Meta for Developers → My Apps → Create App. Choose the Business type and give it your company name. This app belongs to you — your leads never pass through anyone else's app.",
        link: { label: "Meta for Developers", url: "https://developers.facebook.com/apps" },
      },
      {
        title: "Add Facebook Login and Webhooks",
        detail:
          "On the app dashboard, add two products: Facebook Login (for Business) and Webhooks. Under Facebook Login → Settings, paste the redirect URL shown below into Valid OAuth Redirect URIs and save.",
      },
      {
        title: "Copy the App ID and App Secret",
        detail:
          "Settings → Basic on the app dashboard. Paste both into the form below and save. The secret is encrypted here and never shown again.",
      },
      {
        title: "Sign in with Facebook and pick your page",
        detail:
          "Click Connect Facebook. Log in with the account that manages your page, grant the requested permissions, then select the page your lead ads run on. We subscribe it to lead notifications for you.",
      },
      {
        title: "Turn on live delivery",
        detail:
          "One click here — we register the callback address on your app for you. It only works once this CRM is reachable on a public HTTPS address, because Meta checks the address before accepting it. Until then, the Import button still pulls your leads.",
      },
      {
        title: "Request Advanced Access for leads_retrieval",
        detail:
          "App Review → Permissions and Features. Until this is approved, only people with a role on your app can connect and only test leads arrive. Real leads from live ads need Advanced Access — this is Meta's rule, not ours.",
      },
    ],
  },

  google: {
    provider: "google",
    label: "Google Ads Lead Forms",
    leadSource: "google_ads",
    webhookPath: (token) => `/webhooks/google/${token}`,
    credentialFields: [
      {
        key: "googleKey",
        label: "Google key",
        secret: true,
        required: true,
        help: "The key you set on the lead form extension; Google sends it back in every payload.",
      },
    ],
    configFields: [{ key: "customerId", label: "Ads customer ID", secret: false, required: false }],
    defaultFieldMapping: {
      firstName: "FULL_NAME",
      phone: "PHONE_NUMBER",
      email: "EMAIL",
    },
    setupHint:
      "In Google Ads, open your lead form extension, set the webhook URL and key, then use Send test data to confirm it lands.",
  },

  "99acres": portalSpec("99acres", "99acres"),
  magicbricks: portalSpec("magicbricks", "MagicBricks"),
  housing: portalSpec("housing", "Housing.com"),
  nobroker: portalSpec("nobroker", "NoBroker"),

  generic: {
    provider: "generic",
    label: "Website / Zapier / Make",
    leadSource: "website",
    webhookPath: (token) => `/webhooks/generic/${token}`,
    credentialFields: [
      {
        key: "sharedSecret",
        label: "Shared secret",
        secret: true,
        required: false,
        help: "Optional. If set, callers must send it as the X-Webhook-Secret header.",
      },
    ],
    configFields: [],
    defaultFieldMapping: {
      firstName: "firstName",
      lastName: "lastName",
      phone: "phone",
      email: "email",
      notes: "message",
    },
    setupHint: "Point any form, Zap, or Make scenario at this URL with a JSON body.",
  },
};

export function specFor(provider: IntegrationProvider): ProviderSpec {
  return PROVIDER_SPECS[provider];
}
