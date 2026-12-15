/**
 * The browser side of passkey sign-in and device approval, served at /static/connect.js.
 * Buttons declare their steps in data-steps; the script runs them, then reloads or follows data-next.
 */
export const CLIENT_SCRIPT = String.raw`(() => {
  "use strict";

  const decode = (value) => {
    const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
    const binary = atob(base64 + "===".slice((base64.length + 3) % 4));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes.buffer;
  };

  const encode = (buffer) => {
    const bytes = new Uint8Array(buffer);
    let binary = "";
    for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  };

  async function post(path, body) {
    const response = await fetch(path, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body || {}),
    });
    let data = {};
    try {
      data = await response.json();
    } catch (error) {
      data = {};
    }
    if (!response.ok) {
      const failure = new Error(data.error || "failed");
      failure.code = data.error || "failed";
      throw failure;
    }
    return data;
  }

  const withIds = (list) => (list || []).map((item) => Object.assign({}, item, { id: decode(item.id) }));

  const creationOptions = (options) =>
    Object.assign({}, options, {
      challenge: decode(options.challenge),
      user: Object.assign({}, options.user, { id: decode(options.user.id) }),
      excludeCredentials: withIds(options.excludeCredentials),
    });

  const requestOptions = (options) =>
    Object.assign({}, options, {
      challenge: decode(options.challenge),
      allowCredentials: withIds(options.allowCredentials),
    });

  const registration = (credential) => ({
    id: credential.id,
    rawId: encode(credential.rawId),
    type: credential.type,
    response: {
      clientDataJSON: encode(credential.response.clientDataJSON),
      attestationObject: encode(credential.response.attestationObject),
      transports:
        typeof credential.response.getTransports === "function" ? credential.response.getTransports() : [],
    },
    clientExtensionResults: credential.getClientExtensionResults(),
    authenticatorAttachment: credential.authenticatorAttachment || undefined,
  });

  const assertion = (credential) => ({
    id: credential.id,
    rawId: encode(credential.rawId),
    type: credential.type,
    response: {
      clientDataJSON: encode(credential.response.clientDataJSON),
      authenticatorData: encode(credential.response.authenticatorData),
      signature: encode(credential.response.signature),
      userHandle: credential.response.userHandle ? encode(credential.response.userHandle) : undefined,
    },
    clientExtensionResults: credential.getClientExtensionResults(),
    authenticatorAttachment: credential.authenticatorAttachment || undefined,
  });

  const steps = {
    async signin() {
      const options = await post("/auth/signin/options");
      const credential = await navigator.credentials.get({ publicKey: requestOptions(options) });
      await post("/auth/signin/verify", assertion(credential));
    },
    async register() {
      const options = await post("/auth/register/options");
      const credential = await navigator.credentials.create({ publicKey: creationOptions(options) });
      await post("/auth/register/verify", registration(credential));
    },
    async approve(button) {
      await post("/device/approve", { code: button.dataset.code, decision: "approve", replace: button.dataset.replace });
    },
    async deny(button) {
      await post("/device/approve", { code: button.dataset.code, decision: "deny" });
    },
  };

  const explain = (status, error) => {
    if (error && error.name === "NotAllowedError") return status.dataset.cancelled;
    if (error && error.code === "not_verified") return status.dataset.verification;
    if (error && error.code === "expired") return status.dataset.expired;
    return status.dataset.failed;
  };

  const precision = document.querySelector("[data-precision]");
  if (precision) {
    const syncPrecision = () => {
      const memoryOnly = document.querySelector('input[name="read"]:checked')?.value === "memory";
      precision.disabled = memoryOnly;
      precision.hidden = memoryOnly;
      if (memoryOnly) precision.querySelector('[value="ratios"]').checked = true;
    };
    document.addEventListener("change", syncPrecision);
    syncPrecision();
  }

  document.addEventListener("click", async (event) => {
    const button = event.target instanceof Element ? event.target.closest("button[data-steps]") : null;
    if (!button) return;
    event.preventDefault();
    const status = document.querySelector("[data-status]");
    const names = button.dataset.steps.split(" ");
    if (names.some((name) => name === "signin" || name === "register") && !window.PublicKeyCredential) {
      if (status) status.textContent = status.dataset.unsupported;
      return;
    }
    const buttons = Array.from(document.querySelectorAll("button"));
    buttons.forEach((item) => {
      item.disabled = true;
    });
    if (status) status.textContent = "";
    try {
      for (const name of names) await steps[name](button);
      window.location.assign(button.dataset.next || window.location.href);
    } catch (error) {
      if (error.code === "confirm_replacement") {
        window.location.reload();
        return;
      }
      if (status) status.textContent = explain(status, error);
      buttons.forEach((item) => {
        item.disabled = false;
      });
    }
  });
})();
`;
