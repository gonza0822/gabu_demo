import { usuariosModel } from '@/generated/prisma/models';
import { getPrisma } from '@/lib/prisma/prisma';
import {
    getLoginExpirationSeconds,
    validateUserLogin,
    ValidateUserLoginErrorReason,
} from '@/lib/auth/validateUserLogin';

export type LoginTimingBreakdown = {
    admAuthMs: number;
    admAuthStatus: number | null;
    sqlUsuariosMs: number;
    sqlUsuariosRows: number;
    totalUserLoginMs: number;
};

type LoginResult =
    | {
        result: true;
        token: string;
        supervisor: boolean;
        expirationSeconds: number;
        timing: LoginTimingBreakdown;
      }
    | {
        result: false;
        reason: ValidateUserLoginErrorReason | "expired";
        timing: LoginTimingBreakdown;
      };

class User {
    userName: string;
    password: string;
    client: string;

    constructor(userName: string, password: string, client: string) {
        this.userName = userName;
        this.password = password;
        this.client = client;
    }

    async login(): Promise<LoginResult> {
        const tAll = Date.now();

        const apiLogin = await validateUserLogin(this.userName, this.password);
        const admAuthMs = apiLogin.timingMs.fetchMs;
        const admAuthStatus = apiLogin.timingMs.status;

        if (!apiLogin.ok) {
            const timing: LoginTimingBreakdown = {
                admAuthMs,
                admAuthStatus,
                sqlUsuariosMs: 0,
                sqlUsuariosRows: 0,
                totalUserLoginMs: Date.now() - tAll,
            };
            console.log(`[login-timing] user.login FAIL reason=${apiLogin.reason}`, timing);
            return {
                result: false,
                reason: apiLogin.reason,
                timing,
            };
        }

        const expirationSeconds = getLoginExpirationSeconds(apiLogin.expiracion);

        if (expirationSeconds <= 0) {
            const timing: LoginTimingBreakdown = {
                admAuthMs,
                admAuthStatus,
                sqlUsuariosMs: 0,
                sqlUsuariosRows: 0,
                totalUserLoginMs: Date.now() - tAll,
            };
            console.log(`[login-timing] user.login FAIL reason=expired`, timing);
            return {
                result: false,
                reason: "expired",
                timing,
            };
        }

        const tSql = Date.now();
        const prisma = getPrisma(this.client);
        const listUsers: usuariosModel[] = await prisma.usuarios.findMany();
        const sqlUsuariosMs = Date.now() - tSql;
        const matchedUser = listUsers.find(
            (user) => this.userName.trim() === user.idUsuario
        );

        const timing: LoginTimingBreakdown = {
            admAuthMs,
            admAuthStatus,
            sqlUsuariosMs,
            sqlUsuariosRows: listUsers.length,
            totalUserLoginMs: Date.now() - tAll,
        };
        console.log(`[login-timing] user.login OK`, timing);

        return {
            result: true,
            token: apiLogin.token,
            supervisor: !!matchedUser?.supervisor,
            expirationSeconds,
            timing,
        };
    }
}

export default User;
