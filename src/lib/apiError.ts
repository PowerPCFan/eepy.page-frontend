import { t } from "$lib/i18n";
import type { components } from "../api";

export type ErrorCode = components["schemas"]["ErrorCode"];

export interface ApiErrorBody {
    error: ErrorCode;
    message: string;
    params: Record<string, unknown>;
}

export function isApiErrorBody(value: unknown): value is ApiErrorBody {
    if (typeof value !== "object" || value === null) {
        return false;
    }

    const obj = value as Record<string, unknown>;

    return typeof obj.error === "string" && typeof obj.message === "string";
}

export function parseApiError(error: unknown, fallbackStatus?: number): ApiErrorBody {
    if (isApiErrorBody(error)) {
        const rawParams = (error as { params?: unknown }).params;
        let params: Record<string, unknown> = {};

        if (rawParams && typeof rawParams === "object" && !Array.isArray(rawParams)) {
            params = rawParams as Record<string, unknown>;
        }

        return {
            error: error.error,
            message: error.message,
            params,
        };
    }

    let code: ErrorCode = "BAD_REQUEST";
    if (fallbackStatus && fallbackStatus >= 500) {
        code = "INTERNAL_ERROR";
    }

    let message = "An unexpected error occurred.";
    if (fallbackStatus) {
        message = `An unexpected error occurred. Status code: ${fallbackStatus}`;
    }

    return {
        error: code,
        message,
        params: {},
    };
}

export function resolveLocalizedError(apiError: ApiErrorBody, fallback?: string): string {
    const key = `errors.codes.${apiError.error}`;

    try {
        const translated = t(key, apiError.params as Record<string, string | number>);
        if (translated && translated !== key && !translated.startsWith("[")) {
            return translated;
        }
    } catch {}

    if (apiError.message && apiError.message.trim()) {
        return apiError.message;
    }

    return fallback ?? "An unexpected error occurred.";
}
