import { usuariosModel } from '@/generated/prisma/models';
import { getPrisma } from '@/lib/prisma/prisma';

const SESSION_SECONDS = 60 * 60 * 24;

type LoginResult =
    | { result: true; token: string; supervisor: boolean; expirationSeconds: number }
    | { result: false; reason: "invalid_credentials" };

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
        const prisma = getPrisma(this.client);
        const listUsers: usuariosModel[] = await prisma.usuarios.findMany();
        const matchedUser = listUsers.find(
            (user) => this.userName.trim() === user.idUsuario && this.password.trim() === user.clave
        );

        if (!matchedUser) {
            return {
                result: false,
                reason: "invalid_credentials",
            };
        }

        return {
            result: true,
            token: Math.random().toString(36).substring(2),
            supervisor: !!matchedUser.supervisor,
            expirationSeconds: SESSION_SECONDS,
        };
    }
}

export default User;
