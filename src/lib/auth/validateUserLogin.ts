import apiValidationUser from "@/config/apiValidationUser.json";

type ApiLoginResponse = {
    token: string;
    expiracion: string;
};

export type ValidateUserLoginErrorReason =
    | "connection_error"
    | "invalid_credentials"
    | "invalid_response"
    | "auth_service_error";

export type ValidateUserLoginResult =
    | { ok: true; token: string; expiracion: string; timingMs: { fetchMs: number; status: number } }
    | { ok: false; reason: ValidateUserLoginErrorReason; timingMs: { fetchMs: number; status: number | null } };

function resolveLoginUrl(loginUrl: string): string {
    try {
        const url = new URL(loginUrl);
        if (url.hostname === "localhost") {
            url.hostname = "127.0.0.1";
        }
        return url.toString();
    } catch {
        return loginUrl;
    }
}

function parseApiLoginResponse(raw: string): ApiLoginResponse | null {
    try {
        const data = JSON.parse(raw) as Record<string, unknown>;
        const token = data.token ?? data.Token;
        const expiracion = data.expiracion ?? data.Expiracion;

        if (typeof token !== "string" || typeof expiracion !== "string") {
            return null;
        }

        if (!token.trim() || !expiracion.trim()) {
            return null;
        }

        return { token, expiracion };
    } catch {
        return null;
    }
}

/** Detecta rechazo de credenciales típico de ADM.Auth (400/401). */
function isCredentialRejection(status: number, raw: string): boolean {
    if (status === 401) return true;
    if (status !== 400) return false;

    const lower = raw.toLowerCase();
    return (
        lower.includes("loginincorrecto") ||
        lower.includes("contraseña") ||
        lower.includes("password") ||
        lower.includes("credencial") ||
        lower.includes("usuario o contraseña")
    );
}

export function getLoginExpirationSeconds(expiracion: string): number {
    const expiresAt = new Date(expiracion).getTime();

    if (Number.isNaN(expiresAt)) {
        return 0;
    }

    const seconds = Math.floor((expiresAt - Date.now()) / 1000);
    return Math.max(seconds, 0);
}

export async function validateUserLogin(
    userName: string,
    password: string
): Promise<ValidateUserLoginResult> {
    let response: Response;
    const t0 = Date.now();

    try {
        response = await fetch(resolveLoginUrl(apiValidationUser.loginUrl), {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Accept: "application/json",
            },
            body: JSON.stringify({ userName, password }),
        });
    } catch {
        const fetchMs = Date.now() - t0;
        console.log(`[login-timing] admAuth.fetch ERROR ms=${fetchMs}`);
        return { ok: false, reason: "connection_error", timingMs: { fetchMs, status: null } };
    }

    const raw = await response.text();
    const fetchMs = Date.now() - t0;

    if (!response.ok) {
        const reason = isCredentialRejection(response.status, raw)
            ? "invalid_credentials"
            : "auth_service_error";
        console.log(
            `[login-timing] admAuth.non_ok ms=${fetchMs} status=${response.status} reason=${reason} body=${raw.slice(0, 200)}`
        );
        return {
            ok: false,
            reason,
            timingMs: { fetchMs, status: response.status },
        };
    }

    const data = parseApiLoginResponse(raw);

    if (!data) {
        console.log(`[login-timing] admAuth.invalid_response ms=${fetchMs} body=${raw.slice(0, 200)}`);
        return {
            ok: false,
            reason: "invalid_response",
            timingMs: { fetchMs, status: response.status },
        };
    }

    console.log(`[login-timing] admAuth.ok ms=${fetchMs} status=${response.status}`);
    return {
        ok: true,
        token: data.token,
        expiracion: data.expiracion,
        timingMs: { fetchMs, status: response.status },
    };
}
