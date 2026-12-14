import { getPrisma } from "@/lib/prisma/prisma";
import { parseBienId, type BienIdKeys } from "@/lib/fixedAssets/assetQr";
import type { InventarioBienRow } from "@/lib/fixedAssets/scanAssetSummary";

export type { InventarioBienRow };

export const INVENTARIO_ESTADO_CORRECTO = "correcto";

function formatFecEstado(value: Date): string {
    return new Intl.DateTimeFormat("es-AR", {
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
    }).format(value);
}

function toCoord(value: unknown): number | null {
    if (typeof value === "number") return Number.isFinite(value) ? value : null;
    if (typeof value === "string" && value.trim() !== "") {
        const parsed = Number(value);
        return Number.isFinite(parsed) ? parsed : null;
    }
    return null;
}

function toRow(
    keys: BienIdKeys,
    estado: string,
    fecEstado: Date,
    idUsuario: string,
    latitud: number | null,
    longitud: number | null
): InventarioBienRow {
    const bienId = `${keys.idCodigo}-${keys.idSubien}-${keys.idSubtra}-${keys.idSufijo}`;
    const lat = toCoord(latitud);
    const lng = toCoord(longitud);
    const hasPoint = lat != null && lng != null && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;
    return {
        bienId,
        estado,
        fecEstado: fecEstado.toISOString(),
        fecEstadoLabel: formatFecEstado(fecEstado),
        idUsuario,
        latitud: hasPoint ? lat : null,
        longitud: hasPoint ? lng : null,
    };
}

export function parseInventarioCoords(latitud: unknown, longitud: unknown): { latitud: number; longitud: number } {
    const lat = toCoord(latitud);
    const lng = toCoord(longitud);
    if (lat == null || lng == null || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
        throw new Error("Para actualizar el estado hace falta la ubicación.");
    }
    return { latitud: lat, longitud: lng };
}

export default class InventarioBien {
    constructor(
        private client: string,
        private userId: string
    ) {}

    async getLast(bienId: string): Promise<InventarioBienRow | null> {
        const keys = parseBienId(bienId);
        if (!keys) {
            throw new Error("Identificador de bien inválido.");
        }
        const prisma = getPrisma(this.client);
        const row = await prisma.inventarioBien.findFirst({
            where: {
                idCodigo: keys.idCodigo,
                idSubien: keys.idSubien,
                idSubtra: keys.idSubtra,
                idSufijo: keys.idSufijo,
            },
            orderBy: { fecEstado: "desc" },
        });
        if (!row) return null;
        return toRow(keys, row.estado, row.fecEstado, row.idUsuario, row.latitud, row.longitud);
    }

    async confirm(bienId: string, coords: { latitud: number; longitud: number }): Promise<InventarioBienRow> {
        const keys = parseBienId(bienId);
        if (!keys) {
            throw new Error("Identificador de bien inválido.");
        }
        const point = parseInventarioCoords(coords.latitud, coords.longitud);
        const prisma = getPrisma(this.client);
        const created = await prisma.inventarioBien.create({
            data: {
                idCodigo: keys.idCodigo,
                idSubien: keys.idSubien,
                idSubtra: keys.idSubtra,
                idSufijo: keys.idSufijo,
                estado: INVENTARIO_ESTADO_CORRECTO,
                fecEstado: new Date(),
                idUsuario: this.userId,
                latitud: point.latitud,
                longitud: point.longitud,
            },
        });
        return toRow(keys, created.estado, created.fecEstado, created.idUsuario, created.latitud, created.longitud);
    }
}
