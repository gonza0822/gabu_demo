import { ConverFieldModel } from "@/generated/prisma/models";
import { PrismaClient } from "@/generated/prisma/client";
import { getCorePrisma } from "@/lib/prisma/corePrisma";
import { getPrisma } from "@/lib/prisma/prisma";
import { ReOrderData } from "@/lib/models/tables/Table";
import { converFieldPk, DEFAULT_CONVER_USER } from "@/lib/models/converFieldKeys";
import FixedAsset from "@/lib/models/fixedAssets/FixedAsset";
import { findIdCencosByCodcia } from "@/util/costCenter/findIdCencosByCodcia";

export type InvestmentType = "projects" | "workOrders" | "charges";

export type InvestmentsData = {
    table: Record<string, unknown>[];
    fieldsManage: ConverFieldModel[];
    blockedChargeCompositeKeys?: string[];
};

export type TransferSupportData = {
    costCenters: { idCencos: string; codcia: string }[];
    existingAssets: { idCodigo: string; descripcion: string | null }[];
};

export type ChargesTransferMode = "new" | "improve";

export type ChargesTransferPayload = {
    selectedRows: Record<string, unknown>[];
    transferMode: ChargesTransferMode;
    selectedAssetId?: string | null;
};

export type ChargesTransferCurrency = "pesos" | "dolares";

export type ChargesTransferSimulationPayload = ChargesTransferPayload & {
    amountCurrency: ChargesTransferCurrency;
};

export type ChargesTransferResult = {
    ok: boolean;
    bienId: string;
    idCodigo: string;
    idSubien: string;
    idSubtra: string;
    idSufijo: string;
    relatedCharges: number;
};

const TABLE_ID_BY_TYPE: Record<InvestmentType, string> = {
    projects: "Proyectos",
    workOrders: "OTrabajo",
    charges: "cargosmagic",
};

class Investments {
    prisma: PrismaClient;
    corePrisma: PrismaClient;
    tableId: string;
    type: InvestmentType;
    client: string;

    constructor(client: string, type: InvestmentType) {
        this.client = client;
        this.prisma = getPrisma(client);
        this.corePrisma = getCorePrisma(client);
        this.type = type;
        this.tableId = TABLE_ID_BY_TYPE[type];
    }

    private getFieldValue(row: Record<string, unknown>, ...candidates: string[]): unknown {
        for (const candidate of candidates) {
            if (candidate in row) return row[candidate];
            const lower = candidate.toLowerCase();
            const key = Object.keys(row).find((k) => k.toLowerCase() === lower);
            if (key) return row[key];
        }
        return undefined;
    }

    private toTrimmedString(value: unknown): string {
        if (value == null) return "";
        return String(value).trim();
    }

    private toNumber(value: unknown): number {
        if (typeof value === "number" && Number.isFinite(value)) return value;
        if (typeof value === "string") {
            const normalized = value.includes(",") ? value.replace(/\./g, "").replace(",", ".") : value;
            const parsed = Number(normalized);
            return Number.isFinite(parsed) ? parsed : 0;
        }
        if (value && typeof value === "object" && !Array.isArray(value)) {
            const maybe = value as { s?: unknown; e?: unknown; d?: unknown };
            if (typeof maybe.s === "number" && typeof maybe.e === "number" && Array.isArray(maybe.d) && maybe.d.length > 0) {
                const digits = `${maybe.d[0]}${maybe.d.slice(1).map((chunk) => String(chunk).padStart(7, "0")).join("")}`;
                const coefficient = Number(digits);
                if (!Number.isFinite(coefficient)) return 0;
                const exponent = maybe.e - (digits.length - 1);
                return (maybe.s < 0 ? -1 : 1) * coefficient * Math.pow(10, exponent);
            }
        }
        return 0;
    }

    private toYyyymm(value: unknown): string {
        if (value == null) return "";
        if (value instanceof Date) {
            const year = value.getUTCFullYear();
            const month = String(value.getUTCMonth() + 1).padStart(2, "0");
            return `${year}${month}`;
        }
        const text = String(value).trim();
        if (!text) return "";
        if (/^\d{6}$/.test(text)) return text;
        if (/^\d{4}-\d{2}/.test(text)) return `${text.slice(0, 4)}${text.slice(5, 7)}`;
        const parsed = new Date(text);
        if (Number.isNaN(parsed.getTime())) return "";
        const year = parsed.getUTCFullYear();
        const month = String(parsed.getUTCMonth() + 1).padStart(2, "0");
        return `${year}${month}`;
    }

    private yyyymmToMmYyyy(value: string): string {
        const v = value.trim();
        if (!/^\d{6}$/.test(v)) return "";
        return `${v.slice(4, 6)}/${v.slice(0, 4)}`;
    }

    /** Clave para insertar: no recorta decimales (1.1 y 1.2 tienen que seguir siendo distintos). */
    private normalizeChargeInsertKey(value: unknown): string {
        if (value == null) return "";
        if (typeof value === "bigint") return String(value);
        if (typeof value === "number" && Number.isFinite(value)) {
            return Number.isInteger(value) ? String(value) : String(value);
        }
        if (value && typeof value === "object" && typeof (value as { toNumber?: () => number }).toNumber === "function") {
            try {
                const n = (value as { toNumber: () => number }).toNumber();
                if (Number.isFinite(n)) return Number.isInteger(n) ? String(n) : String(n);
            } catch {
                /* seguir */
            }
        }
        if (typeof value === "string") {
            const text = value.trim();
            if (!text) return "";
            const normalized = text.includes(",") ? text.replace(/\./g, "").replace(",", ".") : text;
            if (/^-?\d+(\.\d+)?$/.test(normalized)) {
                const n = Number(normalized);
                if (!Number.isFinite(n)) return text;
                return Number.isInteger(n) ? String(n) : String(n);
            }
            return text;
        }
        const asNumber = this.toNumber(value);
        if (asNumber !== 0 && Number.isFinite(asNumber)) {
            return Number.isInteger(asNumber) ? String(asNumber) : String(asNumber);
        }
        return this.toTrimmedString(value);
    }

    private sqlLiteral(value: unknown): string {
        if (value === null || value === undefined) return "NULL";
        if (typeof value === "boolean") return value ? "1" : "0";
        if (typeof value === "number") return Number.isFinite(value) ? String(value) : "NULL";
        if (value instanceof Date) {
            const iso = value.toISOString().replace("T", " ").slice(0, 23);
            return `'${iso}'`;
        }
        return `N'${String(value).replace(/'/g, "''")}'`;
    }

    private normalizeForJson(value: unknown): unknown {
        if (typeof value === "bigint") return value.toString();
        if (value instanceof Date) return value;
        if (Array.isArray(value)) return value.map((item) => this.normalizeForJson(item));
        if (value && typeof value === "object") {
            const out: Record<string, unknown> = {};
            for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
                out[k] = this.normalizeForJson(v);
            }
            return out;
        }
        return value;
    }

    private normalizeChargeKeyPart(value: unknown): string {
        if (value == null) return "";
        if (typeof value === "bigint") return String(value);
        if (typeof value === "number" && Number.isFinite(value)) return String(Math.trunc(value));
        if (value && typeof value === "object" && typeof (value as { toNumber?: () => number }).toNumber === "function") {
            try {
                const n = (value as { toNumber: () => number }).toNumber();
                if (Number.isFinite(n)) return String(Math.trunc(n));
            } catch {
                /* seguir con el resto de coerciones */
            }
        }
        if (typeof value === "string") {
            const text = value.trim();
            if (!text) return "";
            const normalized = text.includes(",") ? text.replace(/\./g, "").replace(",", ".") : text;
            if (/^-?\d+(\.\d+)?$/.test(normalized)) {
                return String(Math.trunc(Number(normalized)));
            }
            return text;
        }
        const asNumber = this.toNumber(value);
        if (Number.isFinite(asNumber)) return String(Math.trunc(asNumber));
        return this.toTrimmedString(value);
    }

    private buildChargeCompositeKey(nrocbt: unknown, idArticulo: unknown, feccbt?: unknown, cdobra?: unknown): string | null {
        const nrocbtKey = this.normalizeChargeKeyPart(nrocbt);
        const idArticuloKey = this.normalizeChargeKeyPart(idArticulo);
        const periodKey = this.toYyyymm(feccbt);
        const cdobraKey = this.normalizeChargeKeyPart(cdobra);
        if (!nrocbtKey || !idArticuloKey || !periodKey || !cdobraKey) return null;
        return `${nrocbtKey}::${idArticuloKey}::${periodKey}::${cdobraKey}`;
    }

    /** Igualdad numérica entre nrocbt / IDArticulo aunque uno sea texto y el otro número. */
    private sqlNumericKey(expr: string): string {
        return `CAST(LTRIM(RTRIM(CAST(${expr} AS VARCHAR(50)))) AS FLOAT)`;
    }

    /** Proyecto / CDOBRA: varchar (collation distinta entre tablas). */
    private sqlTextKey(expr: string): string {
        return `LTRIM(RTRIM(CAST(${expr} AS VARCHAR(50)))) COLLATE DATABASE_DEFAULT`;
    }

    /** Período YYYYMM desde feccbt datetime (`CONVERT` estilo 112; sin TRY_CONVERT: SQL viejo). */
    private sqlPeriodKey(expr: string): string {
        return `CONVERT(CHAR(6), ${expr}, 112)`;
    }

    /** nrocbt / IDArticulo: número o texto, sin CAST a FLOAT si la clave no es numérica. */
    private sqlChargePartMatch(column: string, key: string): string {
        const literal = this.sqlLiteral(key);
        if (/^-?\d+(\.\d+)?$/.test(key)) {
            return `(${this.sqlNumericKey(column)} = ${this.sqlNumericKey(literal)}
                      OR ${this.sqlTextKey(column)} = ${this.sqlTextKey(literal)})`;
        }
        return `${this.sqlTextKey(column)} = ${this.sqlTextKey(literal)}`;
    }

    /** Extra: importe / descripción de la fila elegida, para no tomar otro renglón del mismo comprobante. */
    private sqlSelectedChargeExtras(row: Record<string, unknown>): string {
        const extras: string[] = [];
        const importeKey = Object.keys(row).find((k) => k.toLowerCase() === "importepesos");
        if (importeKey) {
            const importe = this.toNumber(row[importeKey]);
            if (Number.isFinite(importe)) {
                extras.push(
                    `ABS(${this.sqlNumericKey(`c.${this.quoteSqlIdent(importeKey)}`)} - ${importe}) < 0.02`
                );
            }
        }
        const dsKey = Object.keys(row).find((k) => k.toLowerCase() === "dsarticulo");
        if (dsKey) {
            const ds = this.toTrimmedString(row[dsKey]);
            if (ds) {
                extras.push(`${this.sqlTextKey(`c.${this.quoteSqlIdent(dsKey)}`)} = ${this.sqlTextKey(this.sqlLiteral(ds))}`);
            }
        }
        if (extras.length === 0) return "";
        return extras.map((pred) => ` AND ${pred}`).join("");
    }

    private quoteSqlIdent(name: string): string {
        return `[${name.replace(/]/g, "]]")}]`;
    }

    /** Vínculo cargo ↔ relacargoactivo por nrocbt, IDArticulo, feccbt y CDOBRA (la PK de rela es un id autonumérico). */
    private sqlChargeRelaMatch(rAlias: string, cAlias: string): string {
        return `${this.sqlNumericKey(`${rAlias}.nrocbt`)} = ${this.sqlNumericKey(`${cAlias}.nrocbt`)}
                      AND ${this.sqlNumericKey(`${rAlias}.IDArticulo`)} = ${this.sqlNumericKey(`${cAlias}.IDArticulo`)}
                      AND ${this.sqlPeriodKey(`${rAlias}.feccbt`)} = ${this.sqlPeriodKey(`${cAlias}.feccbt`)}
                      AND ${this.sqlTextKey(`${rAlias}.CDOBRA`)} = ${this.sqlTextKey(`${cAlias}.cdobra`)}`;
    }

    private buildFieldsFromRows(
        rows: Record<string, unknown>[],
        fieldsFromDb: ConverFieldModel[]
    ): ConverFieldModel[] {
        const sampleRow = rows[0];
        if (!sampleRow) return fieldsFromDb;

        const rowKeys = Object.keys(sampleRow);
        const fieldsByExactId = new Map<string, ConverFieldModel>();
        for (const field of fieldsFromDb) {
            fieldsByExactId.set(field.IdCampo, field);
        }

        const generated = rowKeys.map((key, index) => {
            const mapped = fieldsByExactId.get(key);
            const browNombre =
                this.type === "workOrders" && key === "cdobra"
                    ? "Cd. obra"
                    : key;
            return {
                IdTabla: this.tableId,
                IdCampo: key,
                BrowNombre: browNombre,
                browformat: mapped?.browformat ?? null,
                listShow: mapped?.listShow ?? true,
                lisordencampos: mapped?.lisordencampos ?? index,
                idIdioma: mapped?.idIdioma ?? null,
                idusuario: mapped?.idusuario ?? null,
            } as ConverFieldModel;
        });

        return generated.sort(
            (a, b) => (a.lisordencampos ?? Number.MAX_SAFE_INTEGER) - (b.lisordencampos ?? Number.MAX_SAFE_INTEGER)
        );
    }

    private async getRows(): Promise<Record<string, unknown>[]> {
        if (this.type === "projects") {
            return this.corePrisma.$queryRawUnsafe<Record<string, unknown>[]>(
                `SELECT * FROM [dbo].[TBLDATOSOBRAS]`
            );
        }
        if (this.type === "workOrders") {
            return this.corePrisma.$queryRawUnsafe<Record<string, unknown>[]>(
                `SELECT
                    b.*,
                    o.[cdObra] AS cdobra
                 FROM [dbo].[TBLBUDGETOBRAS] b
                 LEFT JOIN [PROD_CORE].[dbo].[TBLDATOSOBRAS] o ON o.[idObra] = b.[idObra]`
            );
        }
        return this.prisma.$queryRawUnsafe<Record<string, unknown>[]>(
            `SELECT
                c.*,
                CASE WHEN EXISTS (
                    SELECT 1
                    FROM dbo.relacargoactivo r
                    WHERE ${this.sqlChargeRelaMatch("r", "c")}
                ) THEN 1 ELSE 0 END AS __chargeBlockedFlag
             FROM [dbo].[cargosmagic] c
             ORDER BY [cdobra] DESC, [feccbt] DESC`
        );
    }

    async getAll(): Promise<InvestmentsData> {
        const [table, fieldsFromDb] = await Promise.all([
            this.getRows(),
            this.prisma.converField.findMany({
                where: { IdTabla: this.tableId },
                orderBy: { lisordencampos: "asc" },
            }),
        ]);

        const fieldsManage =
            this.type === "charges" ? fieldsFromDb : this.buildFieldsFromRows(table, fieldsFromDb);

        const blockedChargeCompositeKeys = new Set<string>();
        const normalizedTable = table.map((row) => {
            const normalized = this.normalizeForJson(row) as Record<string, unknown>;
            if (this.type === "charges") {
                const flag = normalized.__chargeBlockedFlag;
                delete normalized.__chargeBlockedFlag;
                const blocked = flag === true || flag === 1 || flag === "1" || Number(flag) === 1;
                normalized.__chargeBlocked = blocked;
                const key = this.buildChargeCompositeKey(
                    this.getFieldValue(normalized, "nrocbt"),
                    this.getFieldValue(normalized, "IDArticulo", "idArticulo", "idarticulo"),
                    this.getFieldValue(normalized, "feccbt"),
                    this.getFieldValue(normalized, "cdobra", "CDOBRA", "cdObra")
                );
                if (blocked && key) blockedChargeCompositeKeys.add(key);
            }
            return normalized;
        });

        return {
            table: normalizedTable,
            fieldsManage,
            blockedChargeCompositeKeys: this.type === "charges" ? Array.from(blockedChargeCompositeKeys) : undefined,
        };
    }

    /** Cargos vinculados a un bien vía relacargoactivo (subacordeón ABM). */
    async getChargesByBienId(bienId: string): Promise<Pick<InvestmentsData, "table" | "fieldsManage">> {
        const parts = bienId.split("-").map((p) => p.trim());
        const idCodigo = parts[0] ?? "";
        const idSubien = parts[1] ?? "000";
        const idSubtra = parts[2] ?? "0";
        const idSufijo = parts[3] ?? "0";
        if (!idCodigo) throw new Error("bienId inválido");

        const [table, fieldsFromDb] = await Promise.all([
            this.prisma.$queryRawUnsafe<Record<string, unknown>[]>(
                `SELECT c.*
                 FROM dbo.cargosmagic c
                 WHERE EXISTS (
                    SELECT 1
                    FROM dbo.relacargoactivo r
                    WHERE ${this.sqlChargeRelaMatch("r", "c")}
                      AND r.idcodigo = ${this.sqlLiteral(idCodigo)}
                      AND r.idsubien = ${this.sqlLiteral(idSubien)}
                      AND r.idsubtra = ${this.sqlLiteral(idSubtra)}
                      AND r.idsufijo = ${this.sqlLiteral(idSufijo)}
                 )
                 ORDER BY c.cdobra DESC, c.feccbt DESC`
            ),
            this.prisma.converField.findMany({
                where: { IdTabla: TABLE_ID_BY_TYPE.charges },
                orderBy: { lisordencampos: "asc" },
            }),
        ]);

        return {
            table: table.map((row) => this.normalizeForJson(row) as Record<string, unknown>),
            fieldsManage: fieldsFromDb,
        };
    }

    async getTransferSupportData(simulationOnly = false): Promise<TransferSupportData> {
        const cabeceraRowsPromise = simulationOnly
            ? this.prisma.$queryRawUnsafe<Array<{ idCodigo: string | null; descripcion: string | null }>>(
                  `SELECT idCodigo, descripcion FROM dbo.cabesimu WHERE idSubien = '000' ORDER BY idCodigo ASC`
              )
            : this.prisma.cabecera.findMany({
                  where: { idSubien: "000" },
                  select: { idCodigo: true, descripcion: true },
                  orderBy: { idCodigo: "asc" },
              });

        const [costCentersRows, cabeceraRows] = await Promise.all([
            this.prisma.cCostos.findMany({
                select: { IdCencos: true, codcia: true },
                orderBy: { IdCencos: "asc" },
            }),
            cabeceraRowsPromise,
        ]);

        const dedupAssets = new Map<string, string | null>();
        for (const row of cabeceraRows) {
            const key = String(row.idCodigo ?? "").trim();
            if (!key || dedupAssets.has(key)) continue;
            dedupAssets.set(key, row.descripcion ?? null);
        }

        return {
            costCenters: costCentersRows.map((row) => ({
                idCencos: row.IdCencos ?? "",
                codcia: row.codcia ?? "",
            })),
            existingAssets: Array.from(dedupAssets.entries()).map(([idCodigo, descripcion]) => ({
                idCodigo,
                descripcion,
            })),
        };
    }

    async transferChargesToFixedAsset(payload: ChargesTransferPayload): Promise<ChargesTransferResult> {
        if (this.type !== "charges") throw new Error("Transferencia de cargos sólo disponible para type=charges");
        const selectedRows = payload.selectedRows ?? [];
        if (selectedRows.length === 0) throw new Error("No hay cargos seleccionados");

        const first = selectedRows[0] as Record<string, unknown>;
        const codcta = this.toTrimmedString(this.getFieldValue(first, "codcta"));
        const cdobra = this.toTrimmedString(this.getFieldValue(first, "cdobra"));
        const cdcuenta = this.toTrimmedString(this.getFieldValue(first, "cdcuenta"));
        const chargeCodcia = this.getFieldValue(first, "codcia", "CODCIA");
        const periodYyyymm = this.toYyyymm(this.getFieldValue(first, "feccbt"));
        const fecOri = this.yyyymmToMmYyyy(periodYyyymm);
        if (!periodYyyymm || !fecOri) throw new Error("No se pudo obtener período feccbt válido");

        const dsarticulos = Array.from(
            new Set(
                selectedRows
                    .map((row) => this.toTrimmedString(this.getFieldValue(row as Record<string, unknown>, "dsarticulo")))
                    .filter((v) => v !== "")
            )
        );
        const dsobra = this.toTrimmedString(this.getFieldValue(first, "DSOBRA", "dsobra"));
        const descripcion = dsarticulos.length === 1 ? dsarticulos[0] : dsobra;

        const totalPesos = selectedRows.reduce(
            (acc, row) => acc + this.toNumber(this.getFieldValue(row as Record<string, unknown>, "importePesos", "importepesos")),
            0
        );
        const totalDolares = selectedRows.reduce(
            (acc, row) => acc + this.toNumber(this.getFieldValue(row as Record<string, unknown>, "importeDolares", "importedolares")),
            0
        );

        const [costCenters] = await Promise.all([
            this.prisma.cCostos.findMany({ select: { IdCencos: true, codcia: true } }),
        ]);
        const fixedAssetForClient = new FixedAsset(this.client);

        const matchingCostCenter = findIdCencosByCodcia(
            costCenters.map((row) => ({ idCencos: row.IdCencos, codcia: row.codcia })),
            chargeCodcia
        );

        const [datosGenerales, cabeceraData, parametrosRows] = await Promise.all([
            fixedAssetForClient.getAbmDatosGenerales(),
            fixedAssetForClient.getAbmCabeceraData(false),
            this.prisma.parametros.findMany({
                where: { idmoextra: "ml" },
                select: { idmoextra: true, fecpro: true, IdTipoAmortizacion: true },
            }),
        ]);

        const parametrosMl = parametrosRows.find((p) => (p.idmoextra ?? "").toLowerCase() === "ml");
        const fecproCabecera = parametrosMl?.fecpro ? this.toYyyymm(parametrosMl.fecpro) : "";
        if (!fecproCabecera) {
            throw new Error("No se encontró fecpro válido en parámetros para idmoextra='ml'");
        }
        const defaultTipoAmortizacionMl = this.toTrimmedString(parametrosMl?.IdTipoAmortizacion) || "1";

        const librosMonedaPesos: Record<string, string> = {
            IDACTIVO: codcta,
            IDTIPOAMORTIZACION: defaultTipoAmortizacionMl,
            IDINDACT: "1",
            IDTIPOPROCESO: "S",
            IDCODAMO: "1",
            ESTCON: "1",
            IDMONEDA: "01",
            FECORI: fecOri,
            FECPRO: fecproCabecera,
            VALORI: String(totalPesos),
            precioVenta: "0",
            vidaUtil: "0",
            valorResidual: "0",
            VrepoeReferencial: String(totalPesos),
            VrepoeAnterior: String(totalPesos),
            VrepoeActual: String(totalPesos),
            VrepoeCierreAnterior: String(totalPesos),
            AmafieReferencial: "0",
            AmefieReferencial: "0",
            AmpefeReferencial: "0",
            AmafieAnterior: "0",
            AmefieAnterior: "0",
            AmpefeAnterior: "0",
            AmafieActual: "0",
            AmefieActual: "0",
            AmpefeActual: "0",
            AmafieCierreAnterior: "0",
            AmefieCierreAnterior: "0",
            AmpefeCierreAnterior: "0",
            valgra21: "0",
            valgra105: "0",
            valnogra: "0",
            valiva21: "0",
            valiva105: "0",
        };

        const librosMe01: Record<string, string> = {
            ...librosMonedaPesos,
            VALORI: String(totalDolares),
            VrepoeReferencial: String(totalDolares),
            VrepoeAnterior: String(totalDolares),
            VrepoeActual: String(totalDolares),
            VrepoeCierreAnterior: String(totalDolares),
        };

        const altaAgregadoBienId =
            payload.transferMode === "improve"
                ? `${this.toTrimmedString(payload.selectedAssetId ?? "")}-000-0-0`
                : undefined;
        if (payload.transferMode === "improve" && !this.toTrimmedString(payload.selectedAssetId ?? "")) {
            throw new Error("Debe seleccionar el bien base para generar una mejora");
        }

        const createResult = await fixedAssetForClient.addBien({
            datosGenerales: {
                descripcion: descripcion || "SIN DESCRIPCION",
                idPlanta: datosGenerales.defaultPlanta ?? undefined,
                idZona: datosGenerales.defaultZona ?? undefined,
                idCencos: matchingCostCenter ?? datosGenerales.defaultCencos ?? undefined,
            },
            // En transferencia de cargos no se debe insertar en Distribucion.
            distribucion: [],
            cabecera: {
                idDescripcion: "",
                cantidad: 1,
                idUnegocio: cabeceraData.defaultUnegocio ?? "",
                idActivo: codcta,
                idZona: datosGenerales.defaultZona ?? "",
                idPlanta: datosGenerales.defaultPlanta ?? "",
                idCencos: matchingCostCenter ?? datosGenerales.defaultCencos ?? "",
                idModelo: cabeceraData.defaultModelo ?? "",
                idOrdenCompra: "",
                idOrigen: "A",
                idProveedor: "",
                idFabricante: "",
                idProyecto: cdobra,
                idSituacion: cdcuenta,
                idFactura: "",
                identificacion: "",
                plidPoliza: "",
                plFecini: "",
                plFecfin: "",
                plidNaturaleza: "",
                plidPrima: "",
                plarticulo: "",
                trFecActivo: "",
                tridActivo: "",
                trFecCencos: "",
                tridCencos: "",
                trFecProyecto: "",
                tridProyecto: "",
                trFecUNegocio: "",
                tridUNegocio: "",
                trFecEmpresa: "",
                tridEmpresa: "",
                marcaSeleccion: false,
                escencial: false,
                nuevo: false,
                fecpro: fecproCabecera,
            },
            libros: {
                MONEDALOCAL: librosMonedaPesos,
                IMPUESTOS: { ...librosMonedaPesos },
                ME02: { ...librosMonedaPesos },
                ME01: librosMe01,
            },
            altaAgregadoBienId,
        });

        if (payload.transferMode === "improve") {
            await this.prisma.$executeRawUnsafe(
                `UPDATE dbo.usSeteos
                 SET altamejoras = COALESCE(altamejoras, 0) + 1`
            );
        }

        const idCodigo = createResult.idCodigo;
        const idSubien = createResult.idSubien;
        const idSubtra = "0";
        const idSufijo = "0";
        const fectra = new Date();
        let linkedCharges = 0;

        for (const row of selectedRows) {
            const r = row as Record<string, unknown>;
            const nrocbtRaw = this.getFieldValue(r, "nrocbt", "NroCbt", "NROCBT");
            const idArticuloRaw = this.getFieldValue(r, "IDArticulo", "idArticulo", "idarticulo", "IdArticulo");
            const feccbtRaw = this.getFieldValue(r, "feccbt", "FecCbt", "FECCBT");
            const cdobraRaw = this.getFieldValue(r, "cdobra", "CDOBRA", "cdObra", "CdObra");
            const nrocbtKey = this.normalizeChargeInsertKey(nrocbtRaw) || this.normalizeChargeKeyPart(nrocbtRaw);
            const idArticuloKey = this.normalizeChargeInsertKey(idArticuloRaw) || this.normalizeChargeKeyPart(idArticuloRaw);
            const periodKey = this.toYyyymm(feccbtRaw);
            const cdobraKey = this.normalizeChargeKeyPart(cdobraRaw);
            if (
                !nrocbtKey ||
                !idArticuloKey ||
                !periodKey ||
                !cdobraKey ||
                nrocbtKey === "0" ||
                idArticuloKey === "0"
            ) {
                throw new Error(
                    `No se pudo insertar relacargoactivo: clave inválida (nrocbt=${String(nrocbtRaw)}, IDArticulo=${String(
                        idArticuloRaw
                    )}, feccbt=${String(feccbtRaw)}, CDOBRA=${String(cdobraRaw)})`
                );
            }
            const extras = this.sqlSelectedChargeExtras(r);
            const buildInsertSql = (extraSql: string) =>
                `INSERT INTO dbo.relacargoactivo (nrocbt, IDArticulo, feccbt, CDOBRA, idcodigo, idsubien, idsubtra, idsufijo, fectra)
                 SELECT TOP 1
                    c.nrocbt,
                    c.IDArticulo,
                    c.feccbt,
                    c.cdobra,
                    ${this.sqlLiteral(idCodigo)},
                    ${this.sqlLiteral(idSubien)},
                    ${this.sqlLiteral(idSubtra)},
                    ${this.sqlLiteral(idSufijo)},
                    ${this.sqlLiteral(fectra)}
                 FROM dbo.cargosmagic c
                 WHERE ${this.sqlChargePartMatch("c.nrocbt", nrocbtKey)}
                   AND ${this.sqlChargePartMatch("c.IDArticulo", idArticuloKey)}
                   AND ${this.sqlPeriodKey("c.feccbt")} = ${this.sqlLiteral(periodKey)}
                   AND ${this.sqlTextKey("c.cdobra")} = ${this.sqlTextKey(this.sqlLiteral(cdobraKey))}
                   ${extraSql}`;
            let inserted = Number(await this.prisma.$executeRawUnsafe(buildInsertSql(extras)));
            if (inserted === 0 && extras) {
                inserted = Number(await this.prisma.$executeRawUnsafe(buildInsertSql("")));
            }
            if (inserted === 0) {
                throw new Error(
                    `No se encontró el cargo en cargosmagic para relacargoactivo (nrocbt=${nrocbtKey}, IDArticulo=${idArticuloKey}, feccbt=${periodKey}, CDOBRA=${cdobraKey}).`
                );
            }
            linkedCharges += 1;
        }

        if (linkedCharges !== selectedRows.length) {
            throw new Error(
                `Se seleccionaron ${selectedRows.length} cargos pero solo se vincularon ${linkedCharges} en relacargoactivo.`
            );
        }

        return {
            ok: true,
            bienId: `${idCodigo}-${idSubien}-${idSubtra}-${idSufijo}`,
            idCodigo,
            idSubien,
            idSubtra,
            idSufijo,
            relatedCharges: linkedCharges,
        };
    }

    async transferChargesToSimulation(payload: ChargesTransferSimulationPayload): Promise<ChargesTransferResult> {
        if (this.type !== "charges") throw new Error("Transferencia de cargos sólo disponible para type=charges");
        const selectedRows = payload.selectedRows ?? [];
        if (selectedRows.length === 0) throw new Error("No hay cargos seleccionados");

        const first = selectedRows[0] as Record<string, unknown>;
        const codcta = this.toTrimmedString(this.getFieldValue(first, "codcta"));
        const cdobra = this.toTrimmedString(this.getFieldValue(first, "cdobra"));
        const cdcuenta = this.toTrimmedString(this.getFieldValue(first, "cdcuenta"));
        const chargeCodcia = this.getFieldValue(first, "codcia", "CODCIA");
        const periodYyyymm = this.toYyyymm(this.getFieldValue(first, "feccbt"));
        const fecOri = this.yyyymmToMmYyyy(periodYyyymm);
        if (!periodYyyymm || !fecOri) throw new Error("No se pudo obtener período feccbt válido");

        const dsarticulos = Array.from(
            new Set(
                selectedRows
                    .map((row) => this.toTrimmedString(this.getFieldValue(row as Record<string, unknown>, "dsarticulo")))
                    .filter((v) => v !== "")
            )
        );
        const dsobra = this.toTrimmedString(this.getFieldValue(first, "DSOBRA", "dsobra"));
        const descripcion = dsarticulos.length === 1 ? dsarticulos[0] : dsobra;

        const totalPesos = selectedRows.reduce(
            (acc, row) => acc + this.toNumber(this.getFieldValue(row as Record<string, unknown>, "importePesos", "importepesos")),
            0
        );
        const totalDolares = selectedRows.reduce(
            (acc, row) => acc + this.toNumber(this.getFieldValue(row as Record<string, unknown>, "importeDolares", "importedolares")),
            0
        );
        const selectedAmount = payload.amountCurrency === "dolares" ? totalDolares : totalPesos;

        const [costCenters] = await Promise.all([
            this.prisma.cCostos.findMany({ select: { IdCencos: true, codcia: true } }),
        ]);
        const fixedAssetForClient = new FixedAsset(this.client);

        const matchingCostCenter = findIdCencosByCodcia(
            costCenters.map((row) => ({ idCencos: row.IdCencos, codcia: row.codcia })),
            chargeCodcia
        );

        const [datosGenerales, cabeceraData, parametrosRows] = await Promise.all([
            fixedAssetForClient.getAbmDatosGenerales(),
            fixedAssetForClient.getAbmCabeceraData(true),
            this.prisma.parametros.findMany({
                where: { idmoextra: "03" },
                select: { idmoextra: true, fecpro: true, IdTipoAmortizacion: true },
            }),
        ]);

        const parametrosSim = parametrosRows.find((p) => (p.idmoextra ?? "").toLowerCase() === "03");
        const fecproCabecera = parametrosSim?.fecpro ? this.toYyyymm(parametrosSim.fecpro) : "";
        if (!fecproCabecera) {
            throw new Error("No se encontró fecpro válido en parámetros para idmoextra='03'");
        }
        const defaultTipoAmortizacion = this.toTrimmedString(parametrosSim?.IdTipoAmortizacion) || "1";

        const librosMe03: Record<string, string> = {
            IDACTIVO: codcta,
            IDTIPOAMORTIZACION: defaultTipoAmortizacion,
            IDINDACT: "1",
            IDTIPOPROCESO: "S",
            IDCODAMO: "1",
            ESTCON: "1",
            IDMONEDA: payload.amountCurrency === "dolares" ? "02" : "01",
            FECORI: fecOri,
            FECPRO: fecproCabecera,
            VALORI: String(selectedAmount),
            precioVenta: "0",
            vidaUtil: "0",
            valorResidual: "0",
            VrepoeReferencial: String(selectedAmount),
            VrepoeAnterior: String(selectedAmount),
            VrepoeActual: String(selectedAmount),
            VrepoeCierreAnterior: String(selectedAmount),
            AmafieReferencial: "0",
            AmefieReferencial: "0",
            AmpefeReferencial: "0",
            AmafieAnterior: "0",
            AmefieAnterior: "0",
            AmpefeAnterior: "0",
            AmafieActual: "0",
            AmefieActual: "0",
            AmpefeActual: "0",
            AmafieCierreAnterior: "0",
            AmefieCierreAnterior: "0",
            AmpefeCierreAnterior: "0",
            valgra21: "0",
            valgra105: "0",
            valnogra: "0",
            valiva21: "0",
            valiva105: "0",
        };

        const altaAgregadoBienId =
            payload.transferMode === "improve"
                ? `${this.toTrimmedString(payload.selectedAssetId ?? "")}-000-0-0`
                : undefined;
        if (payload.transferMode === "improve" && !this.toTrimmedString(payload.selectedAssetId ?? "")) {
            throw new Error("Debe seleccionar el bien base para generar mejora en simulación");
        }

        const createResult = await fixedAssetForClient.addBien({
            simulationOnly: true,
            datosGenerales: {
                descripcion: descripcion || "SIN DESCRIPCION",
                idPlanta: datosGenerales.defaultPlanta ?? undefined,
                idZona: datosGenerales.defaultZona ?? undefined,
                idCencos: matchingCostCenter ?? datosGenerales.defaultCencos ?? undefined,
            },
            distribucion: [],
            cabecera: {
                idDescripcion: "",
                cantidad: 1,
                idUnegocio: cabeceraData.defaultUnegocio ?? "",
                idActivo: codcta,
                idZona: datosGenerales.defaultZona ?? "",
                idPlanta: datosGenerales.defaultPlanta ?? "",
                idCencos: matchingCostCenter ?? datosGenerales.defaultCencos ?? "",
                idModelo: cabeceraData.defaultModelo ?? "",
                idOrdenCompra: "",
                idOrigen: "A",
                idProveedor: "",
                idFabricante: "",
                idProyecto: cdobra,
                idSituacion: cdcuenta,
                idFactura: "",
                identificacion: "",
                plidPoliza: "",
                plFecini: "",
                plFecfin: "",
                plidNaturaleza: "",
                plidPrima: "",
                plarticulo: "",
                trFecActivo: "",
                tridActivo: "",
                trFecCencos: "",
                tridCencos: "",
                trFecProyecto: "",
                tridProyecto: "",
                trFecUNegocio: "",
                tridUNegocio: "",
                trFecEmpresa: "",
                tridEmpresa: "",
                marcaSeleccion: false,
                escencial: false,
                nuevo: false,
                fecpro: fecproCabecera,
            },
            libros: {
                ME03: librosMe03,
            },
            altaAgregadoBienId,
        });

        const idCodigo = createResult.idCodigo;
        const idSubien = createResult.idSubien;
        const idSubtra = "0";
        const idSufijo = "0";

        return {
            ok: true,
            bienId: `${idCodigo}-${idSubien}-${idSubtra}-${idSufijo}`,
            idCodigo,
            idSubien,
            idSubtra,
            idSufijo,
            relatedCharges: selectedRows.length,
        };
    }

    async setListShow(fieldId: string, listShow: boolean): Promise<ConverFieldModel> {
        return this.prisma.converField.upsert({
            where: converFieldPk(this.tableId, fieldId),
            update: { listShow },
            create: {
                IdTabla: this.tableId,
                IdCampo: fieldId,
                BrowNombre: fieldId,
                browformat: null,
                listShow,
                lisordencampos: null,
                idIdioma: null,
                idusuario: DEFAULT_CONVER_USER,
            },
        });
    }

    async changeOrder(newOrder: ReOrderData): Promise<ConverFieldModel[]> {
        const updatedRecords: ConverFieldModel[] = [];
        for (const item of newOrder) {
            const updated = await this.prisma.converField.update({
                where: converFieldPk(item.tableId, item.fieldId),
                data: { lisordencampos: item.order },
            });
            updatedRecords.push(updated);
        }
        return updatedRecords;
    }
}

export default Investments;
