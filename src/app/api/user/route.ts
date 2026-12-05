import User from '@/lib/models/User';
import Client from '@/lib/models/Client';
import { NextResponse } from 'next/server';
import { deleteSessionStore, setSessionStore } from '@/lib/session/sessionStore';
import { createRequestId, errorJson, logApiError } from '@/lib/logger';

type UserPostRequest = {
    userName: string,
    password: string,
    client: string
}

type UserPostResponse = {
    user: string,
    supervisor: boolean
}

type ErrorResponse = {
    message: string,
    status: number,
    requestId?: string,
}

const ROUTE = '/api/user';

type LoginFailureReason =
    | "connection_error"
    | "invalid_credentials"
    | "invalid_response"
    | "auth_service_error"
    | "expired";

function getLoginErrorMessage(reason: LoginFailureReason, client: string): string {
    switch (reason) {
        case "connection_error":
            return "No se pudo conectar con el servicio de autenticación. Verifique que esté en ejecución.";
        case "auth_service_error":
            return "El servicio de autenticación no respondió correctamente. Intente nuevamente.";
        case "invalid_response":
            return "El servicio de autenticación devolvió una respuesta inválida.";
        case "expired":
            return "La sesión devuelta por el servicio de autenticación ya expiró.";
        default:
            return "Credenciales invalidas para el cliente " + client + ".";
    }
}

/** Solo rechazo de usuario/clave: 401 sin log de error de servidor. */
function isExpectedLoginFailure(reason: LoginFailureReason): reason is "invalid_credentials" {
    return reason === "invalid_credentials";
}

function timingHeader(parts: Record<string, string | number | null | undefined>): string {
    return Object.entries(parts)
        .filter(([, v]) => v !== undefined && v !== null)
        .map(([k, v]) => `${k}=${v}`)
        .join(';');
}

export async function POST(request: Request) : Promise<NextResponse<UserPostResponse | ErrorResponse>> {
    const requestId = createRequestId();
    let client: string | undefined;
    const tAll = Date.now();

    try {
        const tParse = Date.now();
        const body : UserPostRequest = await request.json();
        const parseBodyMs = Date.now() - tParse;
        client = body.client;
        const { userName, password } = body;

        if(!userName || !password){
            return errorJson("Por favor intruduzca el usuario y contraseña.", 400);
        }

        const user : User = new User(userName, password, client);
        const loginRes = await user.login();

        if(loginRes.result){
            const tSession = Date.now();
            await setSessionStore('token', loginRes.token, loginRes.expirationSeconds);
            await setSessionStore('user', userName.trim(), loginRes.expirationSeconds);
            await setSessionStore('client', client, loginRes.expirationSeconds);
            const sessionMs = Date.now() - tSession;
            const totalMs = Date.now() - tAll;

            const header = timingHeader({
                parseBodyMs,
                admAuthMs: loginRes.timing.admAuthMs,
                admAuthStatus: loginRes.timing.admAuthStatus,
                sqlUsuariosMs: loginRes.timing.sqlUsuariosMs,
                sqlUsuariosRows: loginRes.timing.sqlUsuariosRows,
                sessionMs,
                totalMs,
                ok: 1,
            });
            console.log(`[login-timing] route.OK ${header}`);

            const res = NextResponse.json({
                user: userName,
                supervisor: loginRes.supervisor,
            });
            res.headers.set('x-login-timing', header);
            return res;
        }

        const message = getLoginErrorMessage(loginRes.reason, client);
        const totalMs = Date.now() - tAll;
        const header = timingHeader({
            parseBodyMs,
            admAuthMs: loginRes.timing.admAuthMs,
            admAuthStatus: loginRes.timing.admAuthStatus,
            sqlUsuariosMs: loginRes.timing.sqlUsuariosMs,
            sqlUsuariosRows: loginRes.timing.sqlUsuariosRows,
            sessionMs: 0,
            totalMs,
            ok: 0,
            reason: loginRes.reason,
        });
        console.log(`[login-timing] route.FAIL ${header}`);

        if (isExpectedLoginFailure(loginRes.reason)) {
            const res = errorJson(message, 401);
            res.headers.set('x-login-timing', header);
            return res;
        }

        const status = loginRes.reason === "connection_error" || loginRes.reason === "auth_service_error"
            ? 503
            : 500;

        const loggedId = await logApiError({
            route: ROUTE,
            err: new Error(message),
            client,
            petition: 'POST',
            requestId,
            extra: { reason: loginRes.reason, timing: loginRes.timing },
        });
        const res = errorJson(message, status, loggedId);
        res.headers.set('x-login-timing', header);
        return res;
    } catch(err){
        const loggedId = await logApiError({ route: ROUTE, err, client, petition: 'POST', requestId });
        if(err instanceof Error){
            return errorJson(err.message, 500, loggedId);
        }

        return errorJson('Error desconocido en el servidor.', 500, loggedId);
    }
}

export async function GET(request: Request) : Promise<NextResponse<boolean | ErrorResponse>> {
    const requestId = createRequestId();
    let clientName: string | null = null;

    try {
        const params = new URL(request.url)
        clientName = params.searchParams.get("client");
        
        if(clientName){
            const client = new Client(clientName);

            await client.connect();
            
            return NextResponse.json(true);
        }
        
        if(params.searchParams.get("closeSession")){
            await deleteSessionStore('token');
            await deleteSessionStore('user');
            await deleteSessionStore('client');
            await deleteSessionStore('menu');
            return NextResponse.json(true);
        }
        
        throw new Error("No se eligio un cliente");
    } catch(err) {
        const loggedId = await logApiError({
            route: ROUTE,
            err,
            client: clientName ?? undefined,
            petition: 'GET',
            requestId,
        });
        if(err instanceof Error){
            return errorJson(err.message, 500, loggedId);
        }

        return errorJson('Error desconocido en el servidor.', 500, loggedId);
    }

}
