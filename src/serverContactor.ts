import { browser, dev } from "$app/environment";
import { parseApiError, resolveLocalizedError } from "$lib/apiError";
import { getLocale } from "$lib/i18n";
import consola from "consola";
import Cookies from "js-cookie";
import createClient, { type Middleware } from "openapi-fetch";
import type { paths } from "./api";
import { isAuthFailureStatus } from "./authGuard";
import { getAuthToken, redirectToLogin, setAuthToken } from "./helperFuncs";


export let serverURL = "https://api.eepy.page";
if (browser) {
    let subdomain = window.location.hostname.split(".")[0];
    if (subdomain === "canary") {
        serverURL = "https://beta.eepy.page";
    } else if (subdomain === "development") {
        serverURL = "https://alpha.eepy.page";
    }
    if (dev && localStorage.getItem("url_override")) {
        serverURL = localStorage.getItem("url_override") ?? "https://api.eepy.page";
    }
    console.debug("Switched server url to " + serverURL);
}

const client = createClient<paths>({ baseUrl: serverURL });

const RATE_LIMIT_ALERTS = [
    {
        title: "Whoa, slow down!",
        description: "You're sending requests a bit too fast. Try again in {}.",
    },
    {
        title: "You're sending requests a bit fast!",
        description: "Give it {}, then try again.",
    },
    {
        title: "Our servers aren't THAT fast...",
        description: "Slow down! Try again in {}.",
    },
    {
        title: "Easy does it!",
        description: "We hate to do this, but you'll have to wait {} before sending another request.",
    },
    {
        title: "Whoa there!",
        description: "You're sending a lot of requests! Please wait {} before trying again.",
    },
];

function rateLimitWait(response: Response): string {
    const retryAfter = Number(response.headers.get("Retry-After"));
    if (!Number.isFinite(retryAfter) || retryAfter < 1) {
        return "a moment";
    }

    if (retryAfter < 60) {
        return `${retryAfter} ${retryAfter === 1 ? "second" : "seconds"}`;
    }

    const minutes = Math.ceil(retryAfter / 60);
    if (minutes < 60) {
        return `${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
    }

    const hours = Math.ceil(retryAfter / 3600);
    return `${hours} ${hours === 1 ? "hour" : "hours"}`;
}

export function notifyRateLimit(response: Response): { title: string; description: string } {
    const alert = RATE_LIMIT_ALERTS[Math.floor(Math.random() * RATE_LIMIT_ALERTS.length)];
    return {
        title: alert?.title ?? "Too many requests",
        description: alert?.description.replace("{}", rateLimitWait(response)) ?? `Please try again in ${rateLimitWait(response)}.`,
    };
}

function rateLimitError(response: Response): RateLimitError {
    const alert = notifyRateLimit(response);
    return new RateLimitError(alert.description, alert.title);
}

export function getDeviceId(): string {
    if (!browser) return "";
    const DEVICE_ID_KEY = "__eepy_device_id";
    try {
        let deviceId = localStorage.getItem(DEVICE_ID_KEY);
        if (!deviceId) {
            deviceId =
                typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
                    ? crypto.randomUUID()
                    : "dev_" + Math.random().toString(36).substring(2) + Date.now().toString(36);
            localStorage.setItem(DEVICE_ID_KEY, deviceId);
        }
        return deviceId;
    } catch {
        return "";
    }
}

const DeviceIdMiddleware: Middleware = {
    async onRequest({ request }) {
        const deviceId = getDeviceId();
        if (deviceId) {
            request.headers.set("X-Device-Id", deviceId);
        }
        return request;
    }
};

const LocaleMiddleware: Middleware = {
    async onRequest({ request }) {
        if (browser) {
            try {
                const locale = getLocale();
                if (locale) {
                    request.headers.set("X-Locale", locale);
                }
            } catch {}
        }
        return request;
    }
};

const JWTAuthMiddleware: Middleware = {
    async onResponse({ request, response, options }) {
        if (response.status === 429) {
            throw rateLimitError(response);
        }

        if (response.status === 401 && !request.url.endsWith("/refresh")) {
            let errorCode: string | null = null;
            try {
                const payload = await response.clone().json();
                if (payload && typeof payload.error === "string") {
                    errorCode = payload.error;
                }
            } catch {
                errorCode = null;
            }

            if (errorCode === "INVALID_SESSION") {
                const start = new Date();
                consola.info("Refreshing session");

                const authCode = await tryRefreshToken();

                if (!authCode) {
                    consola.warn("Failed to refresh session");
                    redirectToLogin(401);
                    throw new RefreshError("Redirecting to login");
                } else {
                    const ms = new Date().getTime() - start.getTime();
                    consola.info(`Refreshed session in ${ms}ms`);

                    setAuthToken(authCode);
                    const req = request.clone();
                    req.headers.set("Authorization", `Bearer ${authCode}`);
                    return await options.fetch(req);
                }
            }
        }

        return response;
    }
};

// Automatically attach device identifier and refresh auth tokens
client.use(DeviceIdMiddleware);
client.use(LocaleMiddleware);
client.use(JWTAuthMiddleware);

export async function tryRefreshToken(): Promise<string | false> {
    try {
        const headers: Record<string, string> = {};
        const deviceId = getDeviceId();
        if (deviceId) {
            headers["X-Device-Id"] = deviceId;
        }
        if (browser) {
            try {
                const locale = getLocale();
                if (locale) {
                    headers["X-Locale"] = locale;
                }
            } catch {}
        }
        const res = await fetch(`${serverURL}/refresh`, {
            method: "POST",
            headers,
            credentials: "include"
        });

        if (!res.ok) return false;

        const data = await res.json();

        if (data["auth_token"]) {
            // refresh token gets set with the request itself as Set-Cookie header
            return data["auth_token"];
        }

        return false;
    } catch (err) {
        console.error("Refresh token request failed", err);
        return false;
    }
}

export async function digestMessage(message: string): Promise<string> {
    const msgUint8 = new TextEncoder().encode(message); // encode as (utf-8) Uint8Array
    const hashBuffer = await crypto.subtle.digest("SHA-256", msgUint8); // hash the message
    const hashArray = Array.from(new Uint8Array(hashBuffer)); // convert buffer to byte array
    const hashHex = hashArray.map(b => b.toString(16).padStart(2, "0")).join(""); // convert bytes to hex string
    return hashHex;
}

export class UserError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "UserError";
    }
}
export class AuthError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "AuthError";
    }
}
export class RefreshError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "RefreshError";
    }
}
export class MFAError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "MFAError";
    }
}

export class CodeError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "CodeError";
    }
}

export class PermissionError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "PermissionError";
    }
}

export class AccountDisabledError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "AccountDisabledError";
    }
}

function toLocalizedMessage(error: unknown, status: number, fallback: string): string {
    return resolveLocalizedError(parseApiError(error, status), fallback);
}

export class DNSError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "DNSError";
    }
}

export class ConflictError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "ConflictError";
    }
}

export class InviteError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "InviteError";
    }
}

export class LimitError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "LimitError";
    }
}

export class CaptchaError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "CaptchaError";
    }
}

export class RateLimitError extends Error {
    constructor(message: string, public title: string = "Too many requests") {
        super(message);
        this.name = "RateLimitError";
    }
}

export async function login(
    username: string,
    password: string,
    captcha: string,
    mfaCode?: string
): Promise<paths["/login"]["post"]["responses"]["200"]["content"]["application/json"]> {
    const { data, error, response } = await client.POST("/login", {
        body: {
            username,
            password
        },
        params: {
            header: {
                "x-mfa-code": mfaCode,
                "x-captcha-code": captcha
            }
        },
        credentials: "include"
    });

    if (error) {
        const apiError = parseApiError(error, response.status);
        const msg = resolveLocalizedError(apiError);
        switch (apiError.error) {
            case "INVALID_CREDENTIALS":
                throw new AuthError(msg);
            case "ACCOUNT_DISABLED":
                throw new AccountDisabledError(msg);
            case "VERIFICATION_REQUIRED":
                throw new PermissionError(msg);
            case "USER_NOT_FOUND":
                throw new UserError(msg);
            case "MFA_REQUIRED":
                throw new MFAError(msg);
            case "INVALID_CAPTCHA":
                throw new CaptchaError(msg);
            case "RATE_LIMITED":
                throw rateLimitError(response);
            case "PASSWORD_LOGIN_UNSUPPORTED":
                throw new AuthError(msg);
            default:
                throw new Error(msg);
        }
    }

    // @ts-ignore
    return data;
}

export async function register(
    username: string,
    password: string,
    email: string,
    captcha: string
): Promise<paths["/sign-up"]["post"]["responses"]["200"]["content"]["application/json"]> {
    const { data, error, response } = await client.POST("/sign-up", {
        body: { username, password, email, language: navigator.language },
        params: {
            header: {
                "x-captcha-code": captcha,
                "x-refer-code": Cookies.get("referrer")
            }
        }
    });

    if (error) {
        const apiError = parseApiError(error, response.status);
        const msg = resolveLocalizedError(apiError);
        switch (apiError.error) {
            case "INVALID_USERNAME":
            case "DISPOSABLE_EMAIL_NOT_ALLOWED":
            case "VALIDATION_ERROR":
                throw new UserError(msg);
            case "INVALID_CAPTCHA":
                throw new CaptchaError(msg);
            case "USERNAME_TAKEN":
            case "EMAIL_ALREADY_IN_USE":
                throw new ConflictError(msg);
            case "RATE_LIMITED":
                throw rateLimitError(response);
            default:
                throw new Error(msg);
        }
    }

    return data;
}

export async function getStatus(): Promise<
    paths["/status"]["get"]["responses"]["200"]["content"]["application/json"]
> {
    const { data, error, response } = await client.GET("/status");

    if (error) {
        throw new Error(`Failed to get status.`);
    }

    return data;
}

export async function sendForgotCode(
    username: string
): Promise<paths["/recovery/send"]["post"]["responses"]["200"]["content"]["application/json"]> {
    const { data, error, response } = await client.POST("/recovery/send", {
        params: {
            query: { username: username }
        }
    });

    if (error) {
        const apiError = parseApiError(error, response.status);
        const msg = resolveLocalizedError(apiError);
        switch (apiError.error) {
            case "USER_NOT_FOUND":
                throw new UserError(msg);
            case "RATE_LIMITED":
                throw rateLimitError(response);
            default:
                throw new Error(msg);
        }
    }

    return data;
}

export async function confirmPasswordChange(
    id: string,
    password: string
): Promise<paths["/recovery/verify"]["post"]["responses"]["200"]["content"]["application/json"]> {
    const { data, error, response } = await client.POST(`/recovery/verify`, {
        body: { code: id, password }
    });

    if (error) {
        const apiError = parseApiError(error, response.status);
        const msg = resolveLocalizedError(apiError);
        switch (apiError.error) {
            case "INVALID_CODE":
            case "CODE_EXPIRED":
                throw new CodeError(msg);
            case "USER_NOT_FOUND":
                throw new UserError(msg);
            case "RATE_LIMITED":
                throw rateLimitError(response);
            default:
                throw new Error(msg);
        }
    }

    return data;
}

export async function resendEmail(
    username: string
): Promise<paths["/email/send"]["post"]["responses"]["200"]["content"]["application/json"]> {
    const hashed_username = await digestMessage(username);

    const { data, error, response } = await client.POST("/email/send", {
        params: {
            query: { user_id: hashed_username }
        }
    });

    if (error) {
        const apiError = parseApiError(error, response.status);
        const msg = resolveLocalizedError(apiError);
        switch (apiError.error) {
            case "USER_NOT_FOUND":
                throw new UserError(msg);
            case "RATE_LIMITED":
                throw rateLimitError(response);
            default:
                throw new Error(msg);
        }
    }

    return data;
}

export async function verifyEmail(
    code: string
): Promise<paths["/email/verify"]["post"]["responses"]["200"]["content"]["application/json"]> {
    const { data, error, response } = await client.POST("/email/verify", {
        params: {
            query: { code: code }
        }
    });
    if (error) {
        const apiError = parseApiError(error, response.status);
        const msg = resolveLocalizedError(apiError);
        switch (apiError.error) {
            case "INVALID_CODE":
            case "CODE_EXPIRED":
                throw new CodeError(msg);
            case "USER_NOT_FOUND":
                throw new UserError(msg);
            default:
                throw new Error(msg);
        }
    }

    return data;
}

export async function verifyDeletion(
    code: string
): Promise<paths["/deletion/verify"]["delete"]["responses"]["200"]["content"]["application/json"]> {
    const { data, error, response } = await client.DELETE("/deletion/verify", {
        params: {
            query: { code: code }
        }
    });
    if (error) {
        const apiError = parseApiError(error, response.status);
        const msg = resolveLocalizedError(apiError);
        switch (apiError.error) {
            case "INVALID_CODE":
            case "CODE_EXPIRED":
                throw new CodeError(msg);
            case "USER_NOT_FOUND":
                throw new UserError(msg);
            default:
                throw new Error(msg);
        }
    }

    return data;
}

export async function recoverMfaCode(username: string, password: string, backupCode: string) {
    const { data, error, response } = await client.DELETE("/mfa/recovery", {
        body: {
            username,
            password
        },
        params: {
            header: {
                "x-backup-code": backupCode
            }
        }
    });

    if (error) {
        const apiError = parseApiError(error, response.status);
        const msg = resolveLocalizedError(apiError);
        switch (apiError.error) {
            case "INVALID_CREDENTIALS":
                throw new AuthError(msg);
            case "USER_NOT_FOUND":
                throw new UserError(msg);
            case "INVALID_BACKUP_CODE":
                throw new CodeError(msg);
            case "MFA_NOT_ENABLED":
                throw new MFAError(msg);
            default:
                throw new Error(msg);
        }
    }

    return data;
}

export async function domainAvailable(domain: string): Promise<boolean> {
    const { data, error, response } = await client.GET(`/domain/available`, {
        params: { query: { name: domain } }
    });

    return error ? false : true;
}

export class ServerContactor {
    serverURL: string;

    constructor(token: string | null, urlOverride: string | null = null) {
        this.serverURL = serverURL;
        if (urlOverride) {
            this.serverURL = urlOverride;
        }

        if (!getAuthToken() && window.location.pathname !== "/account") {
            redirectToLogin(302);
        }
    }

    async modifyDomain(
        domain: string,
        values: string[],
        type: string,
        oldType: string
    ): Promise<
        paths["/domain/modify"]["patch"]["responses"]["200"]["content"]["application/json"]
    > {
        const { data, error, response } = await client.PATCH("/domain/modify", {
            // @ts-ignore
            body: { domain, type, old_type: oldType, values: values },
            params: {
                //@ts-ignore
                header: { Authorization: `Bearer ${getAuthToken()}` }
            }
        });

        if (error) {
            const apiError = parseApiError(error, response.status);
            const msg = resolveLocalizedError(apiError);
            switch (apiError.error) {
                case "DOMAIN_NOT_OWNED":
                case "FORBIDDEN":
                    throw new PermissionError(msg);
                case "DOMAIN_INVALID_NAME":
                case "DOMAIN_INVALID_RECORD_VALUE":
                case "DOMAIN_INVALID_RECORD_TYPE":
                    throw new DNSError(msg);
                case "DOMAIN_ALREADY_EXISTS":
                    throw new ConflictError(msg);
                case "INVALID_SESSION":
                    throw new AuthError(msg);
                default:
                    throw new Error(msg);
            }
        }

        return data;
    }

    async registerDomain(domain: string, type: string): Promise<string[]> {
        let value: string = "0.0.0.0";
        if (type === "CNAME") {
            value = "example.com";
        }
        if (type === "TXT") {
            value = "sample-value";
        }
        if (type === "AAAA") {
            value = "::";
        }

        const { data, error, response } = await client.POST("/domain/register", {
            // @ts-ignore
            body: { domain, type, values: [value] },
            params: {
                //@ts-ignore
                header: { Authorization: `Bearer ${getAuthToken()}` }
            }
        });

        if (error) {
            const apiError = parseApiError(error, response.status);
            const msg = resolveLocalizedError(apiError);
            switch (apiError.error) {
                case "DOMAIN_TLD_REQUIRED":
                case "DOMAIN_INVALID_NAME":
                case "DOMAIN_INVALID_RECORD_TYPE":
                case "DOMAIN_INVALID_RECORD_VALUE":
                    throw new DNSError(msg);
                case "TLD_NOT_OWNED":
                case "PARENT_DOMAIN_REQUIRED":
                    throw new PermissionError(msg);
                case "DOMAIN_LIMIT_REACHED":
                    throw new LimitError(msg);
                case "DOMAIN_ALREADY_EXISTS":
                case "DOMAIN_RESERVED":
                case "DOMAIN_UNAVAILABLE":
                    throw new ConflictError(msg);
                case "INVALID_SESSION":
                    throw new AuthError(msg);
                default:
                    throw new Error(msg);
            }
        }

        return [value];
    }

    async deleteDomain(
        domain: string,
        type: string
    ): Promise<
        paths["/domain/delete"]["delete"]["responses"]["200"]["content"]["application/json"]
    > {
        const { data, error, response } = await client.DELETE("/domain/delete", {
            params: {
                //@ts-ignore
                header: { Authorization: `Bearer ${getAuthToken()}` },
                query: { domain: domain, type: type }
            }
        });

        if (error) {
            const apiError = parseApiError(error, response.status);
            const msg = resolveLocalizedError(apiError);
            switch (apiError.error) {
                case "DOMAIN_HAS_SUBDOMAINS":
                    throw new UserError(msg);
                case "DOMAIN_NOT_OWNED":
                case "FORBIDDEN":
                    throw new PermissionError(msg);
                case "INVALID_SESSION":
                    throw new AuthError(msg);
                default:
                    throw new Error(msg);
            }
        }

        return data;
    }

    async deleteAccount(
        mfaCode: string
    ): Promise<
        paths["/deletion/send"]["delete"]["responses"]["200"]["content"]["application/json"]
    > {
        const { data, error, response } = await client.DELETE("/deletion/send", {
            params: {
                //@ts-ignore
                header: { Authorization: `Bearer ${getAuthToken()}`, "X-MFA-Code": mfaCode }
            }
        });

        if (error) {
            const apiError = parseApiError(error, response.status);
            const msg = resolveLocalizedError(apiError);
            if (apiError.error === "INVALID_SESSION") {
                throw new AuthError(msg);
            }
            if (apiError.error === "INVALID_MFA_CODE") {
                throw new MFAError(msg);
            }
            throw new Error(msg);
        }

        return data;
    }

    async getAccountSettings(): Promise<
        paths["/settings"]["get"]["responses"]["200"]["content"]["application/json"]
    > {
        const { data, error, response } = await client.GET("/settings", {
            params: {
                //@ts-ignore
                header: { Authorization: `Bearer ${getAuthToken()}` }
            }
        });

        if (error) {
            const apiError = parseApiError(error, response.status);
            const msg = resolveLocalizedError(apiError);
            if (apiError.error === "INVALID_SESSION") {
                throw new AuthError(msg);
            }
            throw new Error(msg);
        }

        return data;
    }

    async getGDPR(): Promise<
        paths["/gdpr"]["get"]["responses"]["200"]["content"]["application/json"]
    > {
        const { data, error, response } = await client.GET("/gdpr", {
            params: {
                header: { Authorization: `Bearer ${getAuthToken()}` }
            }
        });

        if (error) {
            throw new Error(toLocalizedMessage(error, response.status, "Failed to get GDPR data."));
        }

        return data;
    }

    async createInvite(): Promise<
        paths["/invite/create"]["post"]["responses"]["200"]["content"]["application/json"]
    > {
        const { data, error, response } = await client.POST("/invite/create", {
            params: {
                //@ts-ignore
                header: { Authorization: `Bearer ${getAuthToken()}` }
            }
        });

        if (error) {
            const apiError = parseApiError(error, response.status);
            const msg = resolveLocalizedError(apiError);
            switch (apiError.error) {
                case "INVITE_LIMIT_REACHED":
                    throw new ConflictError(msg);
                case "INVALID_SESSION":
                    throw new AuthError(msg);
                default:
                    throw new Error(msg);
            }
        }

        // @ts-ignore
        return data;
    }

    async getDomains(): Promise<
        paths["/domain/get"]["get"]["responses"]["200"]["content"]["application/json"]
    > {
        const { data, error, response } = await client.GET("/domain/get", {
            params: {
                //@ts-ignore
                header: { Authorization: `Bearer ${getAuthToken()}` }
            }
        });

        if (error) {
            //@ts-ignore
            if (isAuthFailureStatus(response.status)) {
                throw new AuthError("Invalid session");
            }

            // @ts-ignore
            throw new Error(`Failed to get domains. Status code: ${response.status}`);
        }

        return data;
    }

    async logOut(id?: string | undefined): Promise<void> {
        consola.info("Logging out session");
        const { error, response } = await client.PATCH(`/logout`, {
            params: {
                header: {
                    Authorization: `Bearer ${getAuthToken()}`,
                    specific: id !== undefined,
                    id: id
                }
            }
        });

        if (error) {
            const apiError = parseApiError(error, response.status);
            const msg = resolveLocalizedError(apiError);
            switch (apiError.error) {
                case "SESSION_NOT_FOUND":
                    throw new UserError(msg);
                case "INVALID_SESSION":
                    throw new AuthError(msg);
                case "FORBIDDEN":
                    throw new PermissionError(msg);
                default:
                    throw new Error(msg);
            }
        }

        return;
    }

    async createReferral(requestedCode: string): Promise<void> {
        consola.info("Logging out session");
        const { error, response } = await client.POST(`/referral`, {
            params: {
                query: {
                    code: requestedCode
                },
                //@ts-ignore

                header: {
                    Authorization: `Bearer ${getAuthToken()}`
                }
            }
        });

        if (error) {
            const apiError = parseApiError(error, response.status);
            const msg = resolveLocalizedError(apiError);
            switch (apiError.error) {
                case "INVALID_REFERRAL_CODE":
                    throw new TypeError(msg);
                case "REFERRAL_CODE_TAKEN":
                    throw new CodeError(msg);
                case "REFERRAL_ALREADY_EXISTS":
                    throw new UserError(msg);
                case "INVALID_SESSION":
                    throw new AuthError(msg);
                default:
                    throw new Error(msg);
            }
        }

        return;
    }
    async getApiKeys() {
        const { data, error, response } = await client.GET("/api/get-keys", {
            params: {
                //@ts-ignore
                header: {
                    Authorization: `Bearer ${getAuthToken()}`
                }
            }
        });

        if (error) {
            // @ts-ignore
            if (isAuthFailureStatus(response.status)) {
                throw new AuthError("Invalid session");
            }

            throw new Error("Failed to get api keys");
        }

        return data;
    }

    async getApiKey(hash: string) {
        const { data, error, response } = await client.GET("/api/get-key", {
            params: {
                //@ts-ignore
                header: {
                    Authorization: `Bearer ${getAuthToken()}`
                },
                query: {
                    hash: hash
                }
            }
        });

        if (error) {
            const apiError = parseApiError(error, response.status);
            const msg = resolveLocalizedError(apiError);
            if (apiError.error === "INVALID_SESSION") {
                throw new AuthError(msg);
            }
            throw new Error(msg);
        }

        return data;
    }

    async deleteApiKey(hash: string) {
        const { data, error, response } = await client.DELETE("/api/delete-key", {
            params: {
                //@ts-ignore
                header: {
                    Authorization: `Bearer ${getAuthToken()}`
                }
            },
            body: {
                hash: hash
            }
        });

        if (error) {
            const apiError = parseApiError(error, response.status);
            const msg = resolveLocalizedError(apiError);
            if (apiError.error === "INVALID_SESSION") {
                throw new AuthError(msg);
            }
            throw new Error(msg);
        }

        return data;
    }

    async createApiKey(
        comment: string,
        domains: string[],
        permissions: ("delete" | "register" | "modify" | "list")[]
    ) {
        const { data, error, response } = await client.POST("/api/create-key", {
            params: {
                //@ts-ignore
                header: {
                    Authorization: `Bearer ${getAuthToken()}`
                }
            },
            body: {
                comment,
                domains,
                permissions
            }
        });

        if (error) {
            const apiError = parseApiError(error, response.status);
            const msg = resolveLocalizedError(apiError);
            switch (apiError.error) {
                case "DOMAIN_NOT_OWNED":
                case "FORBIDDEN":
                    throw new PermissionError(msg);
                case "API_KEY_LIMIT_REACHED":
                    throw new ConflictError(msg);
                case "INVALID_SESSION":
                    throw new AuthError(msg);
                default:
                    throw new Error(msg);
            }
        }

        return data;
    }

    async createMfaCode() {
        const { data, error, response } = await client.POST("/mfa/create", {
            params: {
                //@ts-ignore
                header: {
                    Authorization: `Bearer ${getAuthToken()}`
                }
            }
        });

        if (error) {
            const apiError = parseApiError(error, response.status);
            const msg = resolveLocalizedError(apiError);
            switch (apiError.error) {
                case "INVALID_SESSION":
                    throw new AuthError(msg);
                case "MFA_ALREADY_ENABLED":
                    throw new ConflictError(msg);
                default:
                    throw new Error(msg);
            }
        }

        return data;
    }

    async verifyMfaCode(code: string) {
        const { data, error, response } = await client.POST("/mfa/verify", {
            params: {
                //@ts-ignore
                header: {
                    Authorization: `Bearer ${getAuthToken()}`,
                    "x-mfa-code": code
                }
            }
        });

        if (error) {
            const apiError = parseApiError(error, response.status);
            const msg = resolveLocalizedError(apiError);
            switch (apiError.error) {
                case "INVALID_SESSION":
                    throw new AuthError(msg);
                case "INVALID_MFA_CODE":
                    throw new CodeError(msg);
                case "MFA_ALREADY_ENABLED":
                    throw new ConflictError(msg);
                default:
                    throw new Error(msg);
            }
        }

        return data;
    }

    async deleteMfaCode(code?: string, backupCode?: string) {
        const { data, error, response } = await client.DELETE("/mfa/delete", {
            params: {
                //@ts-ignore
                header: {
                    Authorization: `Bearer ${getAuthToken()}`,
                    "x-mfa-code": code,
                    "x-backup-code": backupCode
                }
            }
        });

        if (error) {
            const apiError = parseApiError(error, response.status);
            const msg = resolveLocalizedError(apiError);
            switch (apiError.error) {
                case "INVALID_SESSION":
                    throw new AuthError(msg);
                case "INVALID_MFA_CODE":
                case "MFA_CODE_REQUIRED":
                    throw new CodeError(msg);
                default:
                    throw new Error(msg);
            }
        }

        return data;
    }

    private throwAdminError(error: unknown, status: number): never {
        const apiError = parseApiError(error, status);
        const msg = resolveLocalizedError(apiError);
        switch (apiError.error) {
            case "INVALID_SESSION":
                throw new AuthError(msg);
            case "FORBIDDEN":
                throw new PermissionError(msg);
            case "USER_NOT_FOUND":
            case "DOMAIN_NOT_FOUND":
                throw new UserError(msg);
            case "DNS_SERVICE_ERROR":
                throw new DNSError(msg);
            case "USER_NOT_BANNED":
            case "DOMAIN_ALREADY_EXISTS":
                throw new ConflictError(msg);
            default:
                throw new Error(msg);
        }
    }

    async findById(id: string) {
        const { data, error, response } = await client.GET("/admin/user/get/id", {
            params: {
                //@ts-ignore
                header: {
                    Authorization: `Bearer ${getAuthToken()}`
                },
                query: {
                    id: id
                }
            }
        });

        if (error) {
            this.throwAdminError(error, response.status);
        }

        return data;
    }

    async findByUsername(username: string) {
        const { data, error, response } = await client.GET("/admin/user/get/username", {
            params: {
                //@ts-ignore
                header: {
                    Authorization: `Bearer ${getAuthToken()}`
                },
                query: {
                    username: username
                }
            }
        });

        if (error) {
            this.throwAdminError(error, response.status);
        }

        return data;
    }

    async findByIps(
        ips: string[]
    ): Promise<ReturnType<Awaited<ServerContactor["findByUsername"]>>[]> {
        // @ts-ignore
        const { data, error, response } = await client.POST("/admin/user/get/ips", {
            params: {
                //@ts-ignore
                header: {
                    Authorization: `Bearer ${getAuthToken()}`
                }
            },
            body: { ips: ips }
        });

        if (error) {
            this.throwAdminError(error, response.status);
        }

        // @ts-ignore
        return data;
    }

    async findByDomain(domain: string) {
        const { data, error, response } = await client.GET("/admin/user/get/domain", {
            params: {
                //@ts-ignore
                header: {
                    Authorization: `Bearer ${getAuthToken()}`
                },
                query: {
                    domain: domain
                }
            }
        });

        if (error) {
            this.throwAdminError(error, response.status);
        }

        return data;
    }

    async findByReferral(referral: string) {
        const { data, error, response } = await client.GET("/admin/user/get/referral", {
            params: {
                //@ts-ignore
                header: {
                    Authorization: `Bearer ${getAuthToken()}`
                },
                query: {
                    referral: referral
                }
            }
        });

        if (error) {
            this.throwAdminError(error, response.status);
        }

        return data;
    }

    async findByEmail(email: string) {
        const { data, error, response } = await client.GET("/admin/user/get/email", {
            params: {
                //@ts-ignore
                header: {
                    Authorization: `Bearer ${getAuthToken()}`
                },
                query: {
                    email: email
                }
            }
        });

        if (error) {
            this.throwAdminError(error, response.status);
        }

        return data;
    }

    async deleteAccountAdmin(account: string, reasons: string[]) {
        const { data, error, response } = await client.DELETE("/admin/user/delete", {
            params: {
                //@ts-ignore
                header: {
                    Authorization: `Bearer ${getAuthToken()}`
                }
            },
            // @ts-ignore
            body: {
                user_id: account,
                reasons: reasons
            }
        });

        if (error) {
            this.throwAdminError(error, response.status);
        }

        return data;
    }

    async reinstateAccount(account: string) {
        const { data, error, response } = await client.POST("/admin/user/reinstate", {
            params: {
                //@ts-ignore
                header: {
                    Authorization: `Bearer ${getAuthToken()}`
                },
                query: {
                    user_id: account
                }
            }
        });

        if (error) {
            this.throwAdminError(error, response.status);
        }

        return data;
    }

    async updatePermission(account: string, permission: string, value: string | boolean | number) {
        const { data, error, response } = await client.PATCH("/admin/user/permission", {
            params: {
                //@ts-ignore
                header: {
                    Authorization: `Bearer ${getAuthToken()}`
                },
                query: {
                    id: account,
                    permission: permission,
                    value: value
                }
            }
        });

        if (error) {
            this.throwAdminError(error, response.status);
        }

        return data;
    }

    async addTld(account: string, tld: string) {
        const { data, error, response } = await client.POST("/admin/user/tld/add", {
            params: {
                //@ts-ignore
                header: {
                    Authorization: `Bearer ${getAuthToken()}`
                },
                query: {
                    id: account,
                    tld: tld
                }
            }
        });

        if (error) {
            this.throwAdminError(error, response.status);
        }

        return data;
    }

    async removeTld(account: string, tld: string) {
        const { data, error, response } = await client.POST("/admin/user/tld/remove", {
            params: {
                //@ts-ignore
                header: {
                    Authorization: `Bearer ${getAuthToken()}`
                },
                query: {
                    id: account,
                    tld: tld
                }
            }
        });

        if (error) {
            this.throwAdminError(error, response.status);
        }

        return data;
    }

    async verify(account: string) {
        const { data, error, response } = await client.POST("/admin/user/verify", {
            params: {
                //@ts-ignore
                header: {
                    Authorization: `Bearer ${getAuthToken()}`
                },
                query: {
                    id: account
                }
            }
        });

        if (error) {
            this.throwAdminError(error, response.status);
        }

        return data;
    }

    async adminDeleteDomain(account: string, domain: string, type: string, reason: string) {
        const { data, error, response } = await client.DELETE("/admin/domain/delete", {
            params: {
                //@ts-ignore
                header: {
                    Authorization: `Bearer ${getAuthToken()}`
                },
                query: {
                    userid: account,
                    reason: reason,
                    domain: domain,
                    // @ts-ignore
                    type: type
                }
            }
        });

        if (error) {
            this.throwAdminError(error, response.status);
        }

        return data;
    }

    async canUseAdminPanel() {
        const { error, response } = await client.GET("/admin/user/can-access", {
            params: {
                //@ts-ignore
                header: {
                    Authorization: `Bearer ${getAuthToken()}`
                }
            }
        });

        if (error) {
            this.throwAdminError(error, response.status);
        }
    }

    async redeemCode(code: string) {
        const { data, error, response } = await client.POST("/redeem", {
            params: {
                //@ts-ignore
                header: {
                    Authorization: `Bearer ${getAuthToken()}`
                },
                query: {
                    code: code
                }
            }
        });

        if (error) {
            const apiError = parseApiError(error, response.status);
            const msg = resolveLocalizedError(apiError);
            switch (apiError.error) {
                case "INVALID_SESSION":
                    throw new AuthError(msg);
                case "INVALID_CODE":
                    throw new CodeError(msg);
                default:
                    throw new Error(msg);
            }
        }

        return data;
    }

    async getWrapped() {
        const { data, error, response } = await client.GET("/profile/wrapped", {
            params: {
                //@ts-ignore
                header: {
                    Authorization: `Bearer ${getAuthToken()}`
                }
            }
        });

        if (error) {
            const apiError = parseApiError(error, response.status);
            const msg = resolveLocalizedError(apiError);
            switch (apiError.error) {
                case "INVALID_SESSION":
                    throw new AuthError(msg);
                case "USER_NOT_FOUND":
                    throw new UserError(msg);
                default:
                    throw new Error(msg);
            }
        }

        return data;
    }
}
