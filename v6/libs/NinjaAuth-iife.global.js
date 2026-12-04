"use strict";
(() => {
  // src/config.ts
  var NINJA_CONNECT = {
    AUTHORIZATION_ENDPOINT: "https://auth.ninjaconnect.io",
    API_BASE_URLS: {
      development: "http://127.0.0.1:8787/v1",
      production: "https://auth.ninjaconnect.io/v1"
    },
    API_PATHS: {
      STATE: "/state",
      EXCHANGE: "/exchange",
      SESSION: "/session",
      LOGOUT: "/logout"
    },
    DEFAULT_SCOPE: "openid profile email offline_access"
  };
  function getNinjaConnectEndpoints(environment) {
    const baseUrl = NINJA_CONNECT.API_BASE_URLS[environment];
    return {
      state: `${baseUrl}${NINJA_CONNECT.API_PATHS.STATE}`,
      exchange: `${baseUrl}${NINJA_CONNECT.API_PATHS.EXCHANGE}`,
      session: `${baseUrl}${NINJA_CONNECT.API_PATHS.SESSION}`,
      logout: `${baseUrl}${NINJA_CONNECT.API_PATHS.LOGOUT}`
    };
  }

  // src/errors/NinjaAuthError.ts
  var NinjaAuthInternalError = class _NinjaAuthInternalError extends Error {
    constructor(code, message, originalError) {
      super(message);
      this.name = "NinjaAuthInternalError";
      this.code = code;
      this.originalError = originalError;
      Object.setPrototypeOf(
        this,
        _NinjaAuthInternalError.prototype
      );
    }
  };

  // src/errors/ErrorHandler.ts
  function NinjaAuthErrorException(code, message, error) {
    if (error instanceof NinjaAuthInternalError) {
      return error;
    }
    return new NinjaAuthInternalError(
      code,
      message,
      error
    );
  }

  // src/oauth/authorization.ts
  function buildAuthorizationUrl(request) {
    const url = new URL(
      "/oauth2/authorize",
      NINJA_CONNECT.AUTHORIZATION_ENDPOINT
    );
    url.searchParams.set("response_type", "code");
    url.searchParams.set("client_id", request.clientId);
    url.searchParams.set("redirect_uri", request.redirectUri);
    url.searchParams.set("scope", request.scope);
    if (request.resource) {
      url.searchParams.set("resource", request.resource);
    }
    url.searchParams.set(
      "code_challenge",
      request.codeChallenge
    );
    url.searchParams.set(
      "code_challenge_method",
      "S256"
    );
    url.searchParams.set("state", request.state);
    return url;
  }
  function parseAuthorizationCallback(responseUrl) {
    let url;
    try {
      url = new URL(responseUrl);
    } catch (error2) {
      throw NinjaAuthErrorException(
        "INVALID_CALLBACK",
        "L'indirizzo di risposta dell'autorizzazione non \xE8 valido.",
        error2
      );
    }
    const error = url.searchParams.get("error");
    if (error) {
      const description = url.searchParams.get("error_description");
      if (error === "access_denied") {
        throw NinjaAuthErrorException(
          "OAUTH_DENIED",
          "L'autorizzazione \xE8 stata negata.",
          error
        );
      }
      throw NinjaAuthErrorException(
        "OAUTH_PROVIDER_ERROR",
        description ? `Il provider di autenticazione ha restituito un errore: ${description}` : `Il provider di autenticazione ha restituito un errore: ${error}`
      );
    }
    const code = url.searchParams.get("code");
    const state = url.searchParams.get("state");
    if (!code) {
      throw NinjaAuthErrorException(
        "INVALID_CALLBACK",
        "Il codice di autorizzazione non \xE8 presente nella risposta.",
        error
      );
    }
    if (!state) {
      throw NinjaAuthErrorException(
        "INVALID_CALLBACK",
        "Lo state non \xE8 presente nella risposta di autorizzazione.",
        error
      );
    }
    return {
      code,
      state
    };
  }

  // src/oauth/state.ts
  function generateState() {
    return crypto.randomUUID();
  }

  // src/utils/pkce.ts
  function base64UrlEncode(buffer) {
    return btoa(String.fromCharCode(...buffer)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  async function generatePKCE() {
    const array = new Uint8Array(32);
    crypto.getRandomValues(array);
    const verifier = base64UrlEncode(array);
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(verifier)
    );
    const challenge = base64UrlEncode(
      new Uint8Array(digest)
    );
    return {
      verifier,
      challenge
    };
  }

  // src/platform/chrome/TransactionStorage.ts
  var PREFIX = "oauth_";
  var ChromeOAuthTransactionStorage = class {
    async save(state, transaction) {
      await chrome.storage.session.set({
        [`${PREFIX}${state}`]: transaction
      });
    }
    async get(state) {
      const key = `${PREFIX}${state}`;
      const result = await chrome.storage.session.get(key);
      return result[key] ?? null;
    }
    async remove(state) {
      await chrome.storage.session.remove(
        `${PREFIX}${state}`
      );
    }
  };

  // src/platform/chrome/AuthorizationLauncher.ts
  var ChromeAuthorizationLauncher = class {
    async launchAuthorization(url) {
      try {
        const responseUrl = await chrome.identity.launchWebAuthFlow({
          url,
          interactive: true
        });
        if (!responseUrl) {
          throw NinjaAuthErrorException(
            "AUTHORIZATION_FAILED",
            "Chrome non ha restituito l'indirizzo di risposta."
          );
        }
        return responseUrl;
      } catch (error) {
        throw NinjaAuthErrorException(
          "AUTHORIZATION_FAILED",
          "Non \uFFFD stato possibile completare l'autorizzazione.",
          error
        );
      }
    }
  };

  // src/platform/web/AuthorizationLauncher.ts
  var CALLBACK_MESSAGE_TYPE = "NINJA_AUTH_WEB_CALLBACK";
  function isRecord(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
  }
  function isMobileBrowser() {
    if (typeof navigator === "undefined") {
      return false;
    }
    const userAgent = navigator.userAgent ?? "";
    const platform = navigator.platform ?? "";
    const isIPadOS = platform === "MacIntel" && navigator.maxTouchPoints > 1;
    return /Android|iPhone|iPad|iPod|IEMobile|Windows Phone|BlackBerry|BB10|Opera Mini/i.test(userAgent) || isIPadOS;
  }
  var WebAuthorizationLauncher = class {
    /**
     * Open the blank popup synchronously while the caller still has the
     * browser's user-activation context. The authorization URL is assigned
     * only after the asynchronous PKCE challenge and server transaction setup.
     */
    prepareAuthorization() {
      if (typeof window === "undefined") {
        throw NinjaAuthErrorException(
          "AUTHORIZATION_FAILED",
          "NinjaAuth: il browser non \xE8 disponibile in questo contesto."
        );
      }
      if (isMobileBrowser()) {
        return null;
      }
      if (typeof window.open !== "function") {
        throw NinjaAuthErrorException(
          "AUTHORIZATION_FAILED",
          "NinjaAuth: il popup di autenticazione non \xE8 disponibile in questo contesto."
        );
      }
      const popup = window.open(
        "about:blank",
        "ninja-auth-login",
        "popup=yes,width=520,height=720,resizable=yes,scrollbars=yes"
      );
      if (!popup) {
        throw NinjaAuthErrorException(
          "AUTHORIZATION_FAILED",
          "NinjaAuth: il popup \xE8 stato bloccato dal browser. Consenti i popup e riprova."
        );
      }
      return popup;
    }
    cancelAuthorization(prepared) {
      if (typeof prepared === "object" && prepared !== null && "close" in prepared && typeof prepared.close === "function") {
        try {
          prepared.close();
        } catch {
        }
      }
    }
    async launchAuthorization(authorizationUrl, prepared) {
      const sameTab = prepared === null;
      const popup = prepared;
      if (!sameTab && (!popup || popup.closed)) {
        throw NinjaAuthErrorException(
          "AUTHORIZATION_FAILED",
          "NinjaAuth: la finestra di autenticazione non \xE8 disponibile."
        );
      }
      let authorizeUrl;
      let redirectUri;
      let expectedState;
      try {
        authorizeUrl = new URL(authorizationUrl);
        const redirect = authorizeUrl.searchParams.get("redirect_uri");
        expectedState = authorizeUrl.searchParams.get("state") ?? "";
        if (!redirect || !expectedState) {
          throw new Error("Missing redirect_uri or state");
        }
        redirectUri = new URL(redirect);
        if (redirectUri.protocol !== "https:" && redirectUri.hostname !== "localhost" && redirectUri.hostname !== "127.0.0.1") {
          throw new Error("OAuth callback must use HTTPS");
        }
      } catch (error) {
        throw NinjaAuthErrorException(
          "INVALID_CALLBACK",
          "NinjaAuth: redirect URI o state non validi.",
          error
        );
      }
      if (typeof window === "undefined") {
        throw NinjaAuthErrorException(
          "AUTHORIZATION_FAILED",
          "NinjaAuth: il popup di autenticazione non \xE8 disponibile in questo contesto."
        );
      }
      if (sameTab) {
        try {
          window.location.assign(authorizeUrl.toString());
          return null;
        } catch (error) {
          throw NinjaAuthErrorException(
            "AUTHORIZATION_FAILED",
            "NinjaAuth: impossibile avviare la navigazione di autenticazione.",
            error
          );
        }
      }
      if (!popup) {
        throw NinjaAuthErrorException(
          "AUTHORIZATION_FAILED",
          "NinjaAuth: la finestra di autenticazione non \xE8 disponibile."
        );
      }
      const bridgeOrigin = window.location.origin;
      return new Promise((resolve, reject) => {
        let settled = false;
        const cleanup = () => {
          window.removeEventListener("message", onMessage);
          window.clearInterval(closePoll);
          window.clearTimeout(timeout);
        };
        const finish = (callback) => {
          if (settled) return;
          settled = true;
          cleanup();
          callback();
        };
        const onMessage = (event) => {
          if (event.source !== popup || event.origin !== bridgeOrigin || !isRecord(event.data) || event.data.type !== CALLBACK_MESSAGE_TYPE) {
            return;
          }
          if (event.data.state !== expectedState) {
            finish(() => reject(NinjaAuthErrorException(
              "STATE_MISMATCH",
              "La verifica di sicurezza dell'autorizzazione non \xE8 riuscita."
            )));
            this.cancelAuthorization(popup);
            return;
          }
          const hasSuccess = event.data.success === true;
          const hasError = typeof event.data.error === "string" && event.data.error.length > 0;
          if (!hasSuccess && !hasError) return;
          const responseUrl = new URL(redirectUri.toString());
          responseUrl.searchParams.set("state", expectedState);
          if (hasSuccess) {
            responseUrl.searchParams.set("success", "true");
          } else if (hasError) {
            responseUrl.searchParams.set("error", event.data.error);
          }
          finish(() => {
            this.cancelAuthorization(popup);
            resolve(responseUrl.toString());
          });
        };
        const closePoll = window.setInterval(() => {
          if (popup.closed) {
            finish(() => reject(NinjaAuthErrorException(
              "AUTHORIZATION_CANCELLED",
              "NinjaAuth: autenticazione annullata."
            )));
          }
        }, 250);
        const timeout = window.setTimeout(() => {
          finish(() => reject(NinjaAuthErrorException(
            "AUTHORIZATION_FAILED",
            "NinjaAuth: il popup di autenticazione \xE8 scaduto."
          )));
          this.cancelAuthorization(popup);
        }, 5 * 60 * 1e3);
        window.addEventListener("message", onMessage);
        try {
          popup.location.replace(authorizeUrl.toString());
        } catch (error) {
          finish(() => reject(NinjaAuthErrorException(
            "AUTHORIZATION_FAILED",
            "NinjaAuth: impossibile avviare il popup di autenticazione.",
            error
          )));
          this.cancelAuthorization(popup);
        }
      });
    }
  };

  // src/session/ExtensionSessionLifecycle.ts
  var ExtensionSessionLifecycle = class {
    constructor() {
      this.handlers = null;
      this.onRuntimeMessage = (message, sender) => {
        if (sender.id && typeof chrome !== "undefined" && sender.id !== chrome.runtime.id) {
          return;
        }
        if (typeof message === "object" && message !== null && "type" in message && (message.type === "LOGIN" || message.type === "LOGOUT" || message.type === "USER_UPDATED")) {
          return;
        }
        this.handlers?.onActivity();
      };
      this.onRuntimeResume = () => {
        this.handlers?.onResume();
      };
    }
    install(handlers) {
      if (this.handlers || typeof chrome === "undefined" || !chrome.runtime) return;
      this.handlers = handlers;
      chrome.runtime.onMessage.addListener(this.onRuntimeMessage);
      chrome.runtime.onStartup.addListener(this.onRuntimeResume);
      chrome.runtime.onInstalled.addListener(this.onRuntimeResume);
    }
    notifySessionChange(session) {
      if (typeof chrome === "undefined" || !chrome.runtime) return;
      void chrome.runtime.sendMessage({
        type: "USER_UPDATED",
        data: session
      }).catch(() => {
      });
    }
    /** The Extension background context is the session authority for its UI clients. */
    notifyLogout() {
    }
    dispose() {
      if (typeof chrome !== "undefined" && chrome.runtime) {
        chrome.runtime.onMessage.removeListener(this.onRuntimeMessage);
        chrome.runtime.onStartup.removeListener(this.onRuntimeResume);
        chrome.runtime.onInstalled.removeListener(this.onRuntimeResume);
      }
      this.handlers = null;
    }
  };

  // src/session/WebSessionLifecycle.ts
  var CHANNEL_NAME = "ninja-auth-session";
  var WebSessionLifecycle = class {
    constructor() {
      this.handlers = null;
      this.channel = null;
      this.onActivity = () => {
        this.handlers?.onActivity();
      };
      this.onVisibilityChange = () => {
        if (typeof document !== "undefined" && document.visibilityState === "visible") {
          this.handlers?.onActivity();
        }
      };
      this.onChannelMessage = (event) => {
        if (event.data?.type === "logout") {
          this.handlers?.onRemoteLogout();
        }
      };
    }
    install(handlers) {
      if (this.handlers) return;
      this.handlers = handlers;
      if (typeof document !== "undefined") {
        document.addEventListener("pointerdown", this.onActivity, { passive: true });
        document.addEventListener("keydown", this.onActivity, { passive: true });
        document.addEventListener("touchstart", this.onActivity, { passive: true });
        document.addEventListener("scroll", this.onActivity, { passive: true });
        document.addEventListener("visibilitychange", this.onVisibilityChange);
      }
      if (typeof window !== "undefined" && typeof BroadcastChannel !== "undefined") {
        this.channel = new BroadcastChannel(CHANNEL_NAME);
        this.channel.addEventListener("message", this.onChannelMessage);
      }
    }
    notifySessionChange(_session) {
    }
    notifyLogout() {
      this.channel?.postMessage({ type: "logout" });
    }
    dispose() {
      if (typeof document !== "undefined") {
        document.removeEventListener("pointerdown", this.onActivity);
        document.removeEventListener("keydown", this.onActivity);
        document.removeEventListener("touchstart", this.onActivity);
        document.removeEventListener("scroll", this.onActivity);
        document.removeEventListener("visibilitychange", this.onVisibilityChange);
      }
      this.channel?.removeEventListener("message", this.onChannelMessage);
      this.channel?.close();
      this.channel = null;
      this.handlers = null;
    }
  };

  // src/session/createSessionLifecycle.ts
  function createSessionLifecycle(platform) {
    return platform === "web" ? new WebSessionLifecycle() : new ExtensionSessionLifecycle();
  }

  // src/NinjaAuth.ts
  var VERSION = "0.1.0";
  function isRecord2(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
  }
  function isNinjaUser(value) {
    return isRecord2(value) && typeof value.id === "string" && (typeof value.email === "string" || value.email === null) && (typeof value.name === "string" || value.name === null) && (typeof value.pictureUrl === "string" || value.pictureUrl === null);
  }
  function isNinjaSessionInfo(value) {
    return isRecord2(value) && typeof value.expiresAt === "string" && Number.isFinite(Date.parse(value.expiresAt)) && typeof value.absoluteExpiresAt === "string" && Number.isFinite(Date.parse(value.absoluteExpiresAt));
  }
  function isNinjaSession(value) {
    if (!isRecord2(value) || typeof value.authenticated !== "boolean") {
      return false;
    }
    if (value.authenticated) {
      return isNinjaUser(value.user) && isNinjaSessionInfo(value.session);
    }
    return value.user === null && value.session === null;
  }
  var _NinjaAuth = class _NinjaAuth {
    constructor() {
      this.config = null;
      this.currentSession = null;
      this.sessionRequestInFlight = null;
      this.lastSessionRefreshAttemptAt = 0;
      this.sessionLifecycle = null;
      this.SESSION_REFRESH_THRESHOLD_MS = 5 * 60 * 1e3;
      this.SESSION_REFRESH_RETRY_MS = 30 * 1e3;
      this.version = VERSION;
      if (_NinjaAuth.instance) {
        return _NinjaAuth.instance;
      }
      _NinjaAuth.instance = this;
    }
    /**
     * initialize the NinjaAuth instance with the provided configuration.
     * @param config - The configuration object for initializing the NinjaAuth instance.
     * @param config.clientId - The client ID for the application;
     * @param config.redirectUri - The redirect URI for the application.
     * @param config.platform - The platform type, either "extension" or "web". Defaults to "web".
     * @param config.environment - The environment type, either "development" or "production". Defaults to "production".
     * @param config.scopes - An optional array of scopes for the authentication request.
     * @returns The initialized NinjaAuth instance.
     */
    init(config) {
      if (this.config !== null) {
        throw NinjaAuthErrorException(
          "INITIALIZATION",
          "NinjaAuth: SDK has already been initialized."
        );
      }
      const supportedPlatforms = config.platform ?? "web";
      if (supportedPlatforms !== "web" && supportedPlatforms !== "extension") {
        throw NinjaAuthErrorException(
          "CONFIGURATION",
          "NinjaAuth: platform must be either 'web' or 'extension'."
        );
      }
      if (!config.clientId) {
        throw NinjaAuthErrorException(
          "CONFIGURATION",
          "NinjaAuth: clientId is required"
        );
      }
      if (!config.redirectUri) {
        throw NinjaAuthErrorException(
          "CONFIGURATION",
          "NinjaAuth: redirectUri is required."
        );
      }
      const environment = config.environment ?? "production";
      if (environment !== "development" && environment !== "production") {
        throw NinjaAuthErrorException(
          "CONFIGURATION",
          "NinjaAuth: environment is production by default. Specify 'development' for testing."
        );
      }
      const defaultScopes = NINJA_CONNECT.DEFAULT_SCOPE ? NINJA_CONNECT.DEFAULT_SCOPE.split(" ") : [];
      const userScopes = config.scopes ? config.scopes?.split(" ") : [];
      const mergedScopes = [.../* @__PURE__ */ new Set([...defaultScopes, ...userScopes])].join(" ");
      this.config = {
        clientId: config.clientId,
        redirectUri: config.redirectUri,
        platform: supportedPlatforms,
        environment,
        scopes: mergedScopes,
        resource: config.resource
      };
      this.sessionLifecycle = createSessionLifecycle(supportedPlatforms);
      this.sessionLifecycle.install({
        onActivity: () => {
          void this.refreshSessionIfNeeded().catch(() => {
          });
        },
        onResume: () => {
          void this.getSession().catch(() => {
          });
        },
        onRemoteLogout: () => this.applyAnonymousSession(false)
      });
      return this;
    }
    /**
     * login initiates the authentication flow for the user. It generates a PKCE challenge and state, constructs the authorization URL, and launches the authorization flow. Upon successful authentication, it exchanges the authorization code for an access token and retrieves the user's profile information.
     * 
     * @returns {Promise<NinjaUser>} A promise that resolves to the authenticated user's profile information.
     */
    async login() {
      if (!this.ensureInitialized()) {
        throw NinjaAuthErrorException(
          "INITIALIZATION_FAILED",
          "NinjaAuth: call init() before login()."
        );
      }
      if (this.config.platform === "web") {
        const authorize = new WebAuthorizationLauncher();
        const prepared = authorize.prepareAuthorization();
        try {
          const { verifier: verifier2 } = await generatePKCE();
          const state2 = generateState();
          const authorizationUrl = await this.registerWebTransaction(state2, verifier2);
          const responseUrl = await authorize.launchAuthorization(
            authorizationUrl,
            prepared
          );
          if (responseUrl === null) {
            return new Promise(() => {
            });
          }
          const callbackUrl = new URL(responseUrl);
          if (callbackUrl.searchParams.get("state") !== state2) {
            throw NinjaAuthErrorException(
              "STATE_MISMATCH",
              "La verifica di sicurezza dell'autorizzazione non \xC3\u0192\xC6\u2019\xC3\u201A\xC2\xA8 riuscita."
            );
          }
          const callbackError = callbackUrl.searchParams.get("error");
          if (callbackError) {
            throw NinjaAuthErrorException(
              callbackError === "access_denied" ? "OAUTH_DENIED" : "OAUTH_PROVIDER_ERROR",
              callbackError === "access_denied" ? "L'autorizzazione \xC3\u0192\xC6\u2019\xC3\u201A\xC2\xA8 stata negata." : "Il provider di autenticazione ha restituito un errore."
            );
          }
          if (callbackUrl.searchParams.get("success") !== "true") {
            throw NinjaAuthErrorException(
              "INVALID_CALLBACK",
              "Il callback backend non ha confermato il completamento dell'autenticazione."
            );
          }
          const session = await this.getSession();
          if (!session.authenticated || !session.user) {
            throw NinjaAuthErrorException(
              "SESSION_NOT_ESTABLISHED",
              "Il backend non ha confermato una sessione NinjaURL attiva."
            );
          }
          return session.user;
        } catch (error) {
          authorize.cancelAuthorization(prepared);
          throw error;
        }
      }
      const { verifier, challenge } = await generatePKCE();
      const state = generateState();
      return this.createAuthFlow(
        new ChromeOAuthTransactionStorage(),
        new ChromeAuthorizationLauncher(),
        verifier,
        challenge,
        state
      );
    }
    getApplicationEndpoint(path) {
      if (!this.config?.redirectUri) {
        throw NinjaAuthErrorException(
          "CONFIGURATION",
          "NinjaAuth: redirectUri is required for the Web application session."
        );
      }
      let callbackUrl;
      try {
        callbackUrl = new URL(this.config.redirectUri);
      } catch (error) {
        throw NinjaAuthErrorException(
          "CONFIGURATION",
          "NinjaAuth: redirectUri is invalid.",
          error
        );
      }
      return `${callbackUrl.origin}/v1/${path}`;
    }
    async registerWebTransaction(state, verifier) {
      let response;
      try {
        response = await fetch(
          getNinjaConnectEndpoints(this.config.environment ?? "production").state,
          {
            method: "POST",
            credentials: "omit",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              state,
              client_id: this.config.clientId,
              code_verifier: verifier,
              redirect_uri: this.config.redirectUri,
              scope: this.config.scopes
            })
          }
        );
      } catch (error) {
        throw NinjaAuthErrorException(
          "NETWORK",
          "Impossibile registrare la transazione OAuth con Ninja Connect.",
          error
        );
      }
      let result;
      try {
        result = await response.json();
      } catch (error) {
        throw NinjaAuthErrorException(
          "INVALID_RESPONSE",
          "Ninja Connect ha restituito una risposta non valida per la transazione OAuth.",
          error
        );
      }
      if (!isRecord2(result) || !response.ok || result.success !== true || !isRecord2(result.data) || typeof result.data.clientId !== "string" || result.data.clientId.length === 0 || typeof result.data.authorizationUrl !== "string") {
        throw NinjaAuthErrorException(
          "OAUTH_STATE_FAILED",
          "Ninja Connect non ha potuto registrare la transazione OAuth.",
          result
        );
      }
      if (this.config.clientId && result.data.clientId !== this.config.clientId) {
        throw NinjaAuthErrorException(
          "OAUTH_CLIENT_MISMATCH",
          "Ninja Connect ha risolto un client ID diverso da quello configurato."
        );
      }
      let authorizationUrl;
      try {
        authorizationUrl = new URL(result.data.authorizationUrl);
      } catch (error) {
        throw NinjaAuthErrorException(
          "INVALID_RESPONSE",
          "Ninja Connect ha restituito un URL di autorizzazione non valido.",
          error
        );
      }
      if (authorizationUrl.origin !== NINJA_CONNECT.AUTHORIZATION_ENDPOINT || authorizationUrl.pathname !== "/oauth2/authorize" || authorizationUrl.searchParams.get("redirect_uri") !== "https://auth.ninjaconnect.io/v1/callback" || authorizationUrl.searchParams.get("state") !== state) {
        throw NinjaAuthErrorException(
          "INVALID_RESPONSE",
          "Ninja Connect ha restituito un URL di autorizzazione non attendibile."
        );
      }
      return authorizationUrl.toString();
    }
    ensureInitialized() {
      if (!this.config) {
        return false;
      }
      return true;
    }
    dispatchSessionChange(session) {
      if (typeof window !== "undefined" && typeof CustomEvent !== "undefined" && typeof window.dispatchEvent === "function") {
        window.dispatchEvent(new CustomEvent("ninja-auth:sessionchange", { detail: session }));
      }
      this.sessionLifecycle?.notifySessionChange(session);
    }
    applyAnonymousSession(notifyOtherContexts) {
      const anonymousSession = {
        authenticated: false,
        user: null,
        session: null
      };
      this.currentSession = anonymousSession;
      this.dispatchSessionChange(anonymousSession);
      if (notifyOtherContexts) {
        this.sessionLifecycle?.notifyLogout();
      }
    }
    async refreshSessionIfNeeded() {
      if (!this.currentSession?.authenticated || !this.currentSession.session) return;
      const expiresAt = Date.parse(this.currentSession.session.expiresAt);
      if (!Number.isFinite(expiresAt) || expiresAt - Date.now() > this.SESSION_REFRESH_THRESHOLD_MS) return;
      if (this.sessionRequestInFlight) {
        await this.sessionRequestInFlight;
        return;
      }
      const now = Date.now();
      if (now - this.lastSessionRefreshAttemptAt < this.SESSION_REFRESH_RETRY_MS) return;
      this.lastSessionRefreshAttemptAt = now;
      await this.getSession();
    }
    async createAuthFlow(storage, authorize, verifier, challenge, state, preparedAuthorization) {
      const authorizationUrl = buildAuthorizationUrl({
        clientId: this.config.clientId,
        redirectUri: this.config.redirectUri,
        codeChallenge: challenge,
        state,
        scope: this.config.scopes,
        resource: this.config.resource ? this.config.resource : void 0
      });
      const transaction = {
        verifier,
        redirectUri: this.config.redirectUri,
        createdAt: Date.now()
      };
      await storage.save(state, transaction);
      let hasPrimaryError = false;
      try {
        const responseUrl = await authorize.launchAuthorization(
          authorizationUrl.toString(),
          preparedAuthorization
        );
        if (responseUrl === null) {
          throw NinjaAuthErrorException(
            "AUTHORIZATION_FAILED",
            "NinjaAuth: il flusso di autorizzazione di questa piattaforma non supporta la navigazione nella scheda corrente."
          );
        }
        const callback = parseAuthorizationCallback(responseUrl);
        if (callback.state !== state) {
          throw NinjaAuthErrorException(
            "STATE_MISMATCH",
            "La verifica di sicurezza dell'autorizzazione non \xC3\u0192\xC6\u2019\xC3\u2020\xE2\u20AC\u2122\xC3\u0192\xE2\u20AC\xA0\xC3\xA2\xE2\u201A\xAC\xE2\u201E\xA2\xC3\u0192\xC6\u2019\xC3\xA2\xE2\u201A\xAC\xC5\xA1\xC3\u0192\xE2\u20AC\u0161\xC3\u201A\xC2\xA8 riuscita."
          );
        }
        const returnedTransaction = await storage.get(state);
        if (!returnedTransaction) {
          throw NinjaAuthErrorException(
            "TRANSACTION_NOT_FOUND",
            "La transazione di autorizzazione non \xC3\u0192\xC6\u2019\xC3\u2020\xE2\u20AC\u2122\xC3\u0192\xE2\u20AC\xA0\xC3\xA2\xE2\u201A\xAC\xE2\u201E\xA2\xC3\u0192\xC6\u2019\xC3\xA2\xE2\u201A\xAC\xC5\xA1\xC3\u0192\xE2\u20AC\u0161\xC3\u201A\xC2\xA8 pi\xC3\u0192\xC6\u2019\xC3\u2020\xE2\u20AC\u2122\xC3\u0192\xE2\u20AC\xA0\xC3\xA2\xE2\u201A\xAC\xE2\u201E\xA2\xC3\u0192\xC6\u2019\xC3\xA2\xE2\u201A\xAC\xC5\xA1\xC3\u0192\xE2\u20AC\u0161\xC3\u201A\xC2\xB9 disponibile."
          );
        }
        return await this.exchangeCodeForToken(
          callback.code,
          returnedTransaction.verifier,
          state,
          returnedTransaction.redirectUri
        );
      } catch (error) {
        hasPrimaryError = true;
        throw error;
      } finally {
        try {
          await storage.remove(state);
        } catch (cleanupError) {
          if (!hasPrimaryError) {
            throw NinjaAuthErrorException(
              "TRANSACTION_CLEANUP_FAILED",
              "Non \xC3\u0192\xC6\u2019\xC3\u2020\xE2\u20AC\u2122\xC3\u0192\xE2\u20AC\xA0\xC3\xA2\xE2\u201A\xAC\xE2\u201E\xA2\xC3\u0192\xC6\u2019\xC3\xA2\xE2\u201A\xAC\xC5\xA1\xC3\u0192\xE2\u20AC\u0161\xC3\u201A\xC2\xA8 stato possibile eliminare la transazione OAuth.",
              cleanupError
            );
          }
        }
      }
    }
    async exchangeCodeForToken(code, verifier, state, redirectUri) {
      let response;
      try {
        response = await fetch(
          getNinjaConnectEndpoints(this.config.environment).exchange,
          {
            method: "POST",
            credentials: "include",
            headers: {
              "Content-Type": "application/json"
            },
            body: JSON.stringify({
              state,
              code,
              client_id: this.config.clientId,
              code_verifier: verifier,
              redirect_uri: redirectUri,
              resource: this.config.resource ? this.config.resource : void 0
            })
          }
        );
      } catch (error) {
        throw NinjaAuthErrorException(
          "NETWORK",
          "Impossibile raggiungere il servizio di autenticazione. Verifica la connessione e riprova.",
          error
        );
      }
      let result;
      try {
        result = await response.json();
      } catch (error) {
        throw NinjaAuthErrorException(
          "INVALID_RESPONSE",
          "Il servizio di autenticazione ha restituito una risposta non valida.",
          error
        );
      }
      if (!isRecord2(result)) {
        throw NinjaAuthErrorException(
          "INVALID_RESPONSE",
          "Il formato della risposta del servizio di autenticazione non \xC3\u0192\xC6\u2019\xC3\u2020\xE2\u20AC\u2122\xC3\u0192\xE2\u20AC\xA0\xC3\xA2\xE2\u201A\xAC\xE2\u201E\xA2\xC3\u0192\xC6\u2019\xC3\xA2\xE2\u201A\xAC\xC5\xA1\xC3\u0192\xE2\u20AC\u0161\xC3\u201A\xC2\xA8 valido.",
          result
        );
      }
      if (!response.ok || result.success !== true) {
        throw NinjaAuthErrorException(
          "EXCHANGE_FAILED",
          "Non \xC3\u0192\xC6\u2019\xC3\u2020\xE2\u20AC\u2122\xC3\u0192\xE2\u20AC\xA0\xC3\xA2\xE2\u201A\xAC\xE2\u201E\xA2\xC3\u0192\xC6\u2019\xC3\xA2\xE2\u201A\xAC\xC5\xA1\xC3\u0192\xE2\u20AC\u0161\xC3\u201A\xC2\xA8 stato possibile completare l'autenticazione. Riprova.",
          result
        );
      }
      if (!isRecord2(result.data) || !isNinjaUser(result.data.user)) {
        throw NinjaAuthErrorException(
          "INVALID_RESPONSE",
          "Il servizio di autenticazione non ha restituito un profilo utente valido.",
          result.data
        );
      }
      return result.data.user;
    }
    /**
     * terminates the user's session by sending a logout request to the server. It ensures that the SDK is initialized before proceeding and handles network errors, invalid responses, and logout failures.
     * reurns {Promise<void>} A promise that resolves when the logout process is complete.
     */
    async logout() {
      if (!this.ensureInitialized()) {
        throw NinjaAuthErrorException(
          "INITIALIZATION_FAILED",
          "NinjaAuth: call init() before logout()."
        );
      }
      let response;
      try {
        response = await fetch(
          this.config.platform === "web" ? this.getApplicationEndpoint("logout") : getNinjaConnectEndpoints(
            this.config.environment ?? "production"
          ).logout,
          {
            method: "POST",
            credentials: "include"
          }
        );
      } catch (error) {
        throw NinjaAuthErrorException(
          "NETWORK",
          "NinjaAuth: unable to complete logout.",
          error
        );
      }
      let result;
      try {
        result = await response.json();
      } catch (error) {
        throw NinjaAuthErrorException(
          "INVALID_RESPONSE",
          "NinjaAuth: the logout service returned an invalid response.",
          error
        );
      }
      if (!isRecord2(result)) {
        throw NinjaAuthErrorException(
          "INVALID_RESPONSE",
          "NinjaAuth: the logout service returned an invalid response envelope.",
          result
        );
      }
      if (!response.ok || result.success !== true) {
        throw NinjaAuthErrorException(
          "LOGOUT_FAILED",
          "NinjaAuth: the server could not confirm logout.",
          result
        );
      }
      if (!isRecord2(result.data) || result.data.loggedOut !== true) {
        throw NinjaAuthErrorException(
          "INVALID_RESPONSE",
          "NinjaAuth: the logout service returned an invalid confirmation.",
          result.data
        );
      }
      this.applyAnonymousSession(true);
    }
    /**
     * 
     * @returns {Promise<NinjaSession>} A promise that resolves to the current session information, including authentication status, user profile, and session details.
     */
    async getSession() {
      if (!this.ensureInitialized()) {
        throw NinjaAuthErrorException(
          "INITIALIZATION_FAILED",
          "NinjaAuth: call init() before getSession()."
        );
      }
      if (this.sessionRequestInFlight) {
        return this.sessionRequestInFlight;
      }
      const request = this.fetchSession();
      this.sessionRequestInFlight = request;
      try {
        return await request;
      } finally {
        if (this.sessionRequestInFlight === request) {
          this.sessionRequestInFlight = null;
        }
      }
    }
    async fetchSession() {
      let response;
      try {
        response = await fetch(
          this.config.platform === "web" ? this.getApplicationEndpoint("session") : getNinjaConnectEndpoints(
            this.config.environment ?? "production"
          ).session,
          {
            method: "GET",
            credentials: "include"
          }
        );
      } catch (error) {
        throw NinjaAuthErrorException(
          "NETWORK",
          "NinjaAuth: unable to retrieve the current session.",
          error
        );
      }
      let result;
      try {
        result = await response.json();
      } catch (error) {
        throw NinjaAuthErrorException(
          "INVALID_RESPONSE",
          "NinjaAuth: the session service returned an invalid response.",
          error
        );
      }
      if (!isRecord2(result)) {
        throw NinjaAuthErrorException(
          "INVALID_RESPONSE",
          "NinjaAuth: the session service returned an invalid response envelope.",
          result
        );
      }
      if (response.status === 401 && result.success === false && isRecord2(result.error) && result.error.code === "INVALID_SESSION") {
        this.applyAnonymousSession(true);
        return {
          authenticated: false,
          user: null,
          session: null
        };
      }
      if (!response.ok || result.success !== true) {
        throw NinjaAuthErrorException(
          "SESSION_FAILED",
          "NinjaAuth: failed to retrieve the current session.",
          result
        );
      }
      if (!isNinjaSession(result.data)) {
        throw NinjaAuthErrorException(
          "INVALID_RESPONSE",
          "NinjaAuth: the session service returned an invalid session payload.",
          result.data
        );
      }
      this.currentSession = result.data;
      this.dispatchSessionChange(result.data);
      return result.data;
    }
  };
  _NinjaAuth.instance = null;
  var NinjaAuth = _NinjaAuth;

  // src/NinjaAuth-iife.ts
  self.NinjaAuth = NinjaAuth;
})();
//# sourceMappingURL=NinjaAuth-iife.global.js.map