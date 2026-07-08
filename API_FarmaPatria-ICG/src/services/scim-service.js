import soap from "soap";
import dotenv from "dotenv";
import path from "path";
import { fileURLToPath } from "url";
import { getConnection, sql } from "../config/db.js";
import { cQuerysSQL } from "../querys/querysSQL.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.join(__dirname, "../../.env") });

const SICM_WSDL = process.env.SICM_WSDL || "http://sicm.gob.ve/sicm.php?wsdl";
const SICM_TOKEN = process.env.SICM_TOKEN;

let sicmClientPromise = null;
const getSicmClient = () => {
  if (!sicmClientPromise) {
    sicmClientPromise = soap.createClientAsync(SICM_WSDL, {
      wsdl_options: { timeout: 60000 },
      timeout: 60000,
    });
  }
  return sicmClientPromise;
};

export class SicmAuthError extends Error {
  constructor(message) {
    super(message);
    this.name = "SicmAuthError";
    this.statusCode = 401;
  }
}

export class SicmError extends Error {
  constructor(message) {
    super(message);
    this.name = "SicmError";
    this.statusCode = 502;
  }
}

const analizarRespuestaSICM = (respuesta) => {
  if (!respuesta || typeof respuesta !== "string") return null;

  const idx = respuesta.indexOf(";");
  if (idx <= 0) return null;

  const codigo = respuesta.substring(0, idx).trim();
  const mensaje = respuesta.substring(idx + 1).trim();

  if (codigo === "0") {
    if (/codigo de seguridad invalido/i.test(mensaje)) {
      console.error("SICM: Token de seguridad invalido detectado");
      return new SicmAuthError(
        "Token de seguridad SICM invalido. Revise SICM_TOKEN en .env",
      );
    }
    return new SicmError("SICM respondio con error: " + mensaje);
  }

  return null;
};

const extraerRespuesta = (respuesta) => {
  const data = respuesta[0]?.return || respuesta[0];
  if (data && data.respuesta && data.resultado.$value)
    return data.resultado.$value;
  if (data && data.respuesta && data.resultado) return data.resultado;

  return data;
};

const extraerYAnalizar = (respuesta) => {
  const raw = extraerRespuesta(respuesta);
  if (raw && typeof raw === "object" && raw.$value) {
    return analizarRespuestaSICM(raw.$value);
  }
  if (typeof raw === "string") {
    return analizarRespuestaSICM(raw);
  }
  return null;
};

export const verificarRif = async (rif) => {
  try {
    if (!rif) return { error: "El RIF es obligatorio" };

    const formatRif = rif.toString().toUpperCase().replace(/-/g, "");
    const client = await getSicmClient();

    const args = {
      cod_seguridad: SICM_TOKEN,
      rif: formatRif,
    };

    const result = await client.check_rifAsync(args);

    const sicmError = extraerYAnalizar(result);
    if (sicmError) throw sicmError;

    const xmlRespuesta = extraerRespuesta(result);

    let xmlString = "";
    if (typeof xmlRespuesta === "string") {
      xmlString = xmlRespuesta;
    } else if (xmlRespuesta && typeof xmlRespuesta === "object") {
      xmlString = JSON.stringify(xmlRespuesta);
    } else {
      xmlString = JSON.stringify(xmlRespuesta);
    }

    let codigo = null;
    let nombre = null;

    const matchCodigo = xmlString.match(/<cod_sicm>(\d+)<\/cod_sicm>/);
    const matchNombre = xmlString.match(/<razon>([^<]+)<\/razon>/);

    if (matchCodigo) {
      codigo = matchCodigo[1];
    }

    if (matchNombre) {
      nombre = matchNombre[1];
    }

    if (codigo) {
      return {
        ok: true,
        cod_sicm: codigo,
        nombre: nombre,
        rifConsultado: formatRif,
      };
    }

    return {
      ok: false,
      error: "RIF no encontrado",
    };
  } catch (error) {
    console.error("Error al verificar el RIF:", error);
    throw error;
  }
};

export const inicializarGuia = async (
  codSicmDestino,
  bultos,
  numFactura,
  codAlmacen,
) => {
  try {
    const client = await getSicmClient();
    const bultosSeguros = Math.max(1, Number(bultos) || 0);
    const args = {
      cod_seguridad: SICM_TOKEN,
      sicm_destino: codSicmDestino,
      bultos: bultosSeguros,
      documentos: numFactura,
    };

    console.log("Inicializando guia");

    const result = await client.inicializar_guiaAsync(args);
    let idGuia = null;

    const rawData = result[0]?.return || result[0];

    if (rawData && typeof rawData === "object" && rawData.$value) {
      const sicmError = analizarRespuestaSICM(rawData.$value);
      if (sicmError) throw sicmError;
      idGuia = rawData.$value;
    } else if (typeof rawData === "string") {
      const sicmError = analizarRespuestaSICM(rawData);
      if (sicmError) throw sicmError;
      idGuia = rawData;
    } else if (rawData && rawData.result) {
      if (typeof rawData.result === "object" && rawData.result.$value) {
        const sicmError = analizarRespuestaSICM(rawData.result.$value);
        if (sicmError) throw sicmError;
        idGuia = rawData.result.$value;
      } else {
        const sicmError = analizarRespuestaSICM(String(rawData.result));
        if (sicmError) throw sicmError;
        idGuia = rawData.result;
      }
    }

    console.log("idguia:", idGuia);

    if (!idGuia || idGuia <= 0 || isNaN(idGuia)) {
      throw new Error("Error SICM al crear guia. Respuesta: " + idGuia);
    }

    return idGuia;
  } catch (error) {
    console.error("Error al inicializar la guia:", error);
    throw error;
  }
};

export const agregarDetalleGuiaDesc = async (
  idGuia,
  codSicmProducto,
  lote,
  precio,
  cantidad,
  descripcion,
) => {
  try {
    const client = await getSicmClient();

    const args = {
      cod_seguridad: SICM_TOKEN,
      cod_guia: idGuia,
      cod_producto: codSicmProducto || "0",
      lote: lote || "GENERICO",
      precio: precio,
      cantidad: cantidad,
      descripcion: descripcion || "Sin Descripcion",
    };

    const result = await client.guia_detalle_descAsync(args);

    const sicmError = extraerYAnalizar(result);
    if (sicmError) throw sicmError;

    const respuesta = extraerRespuesta(result);

    return respuesta;
  } catch (error) {
    console.error("Error al agregar detalle (por descripcion) de la guia:", error);
    throw error;
  }
};

export const aprobarGuia = async (idGuia) => {
  try {
    const client = await getSicmClient();

    const args = {
      cod_seguridad: SICM_TOKEN,
      cod_guia: idGuia,
    };

    console.log("Aprobando guia " + idGuia + "...");

    const result = await client.guia_validarAsync(args);

    const sicmError = extraerYAnalizar(result);
    if (sicmError) throw sicmError;

    return extraerRespuesta(result);
  } catch (error) {
    console.error("Error aprobando guia:", error.message);
    throw error;
  }
};

export const anularGuia = async (idGuia) => {
  try {
    const client = await getSicmClient();

    const args = {
      cod_seguridad: SICM_TOKEN,
      cod_guia: idGuia,
    };

    console.log("Anulando guia " + idGuia + "...");

    const result = await client.guia_anularAsync(args);

    const sicmError = extraerYAnalizar(result);
    if (sicmError) throw sicmError;

    return extraerRespuesta(result);
  } catch (error) {
    console.error("Error anulando guia:", error.message);
    throw error;
  }
};

export const obtenerGuias = async (page, limit) => {
  try {
    const pool = await getConnection();
    const offset = (page - 1) * limit;

    const guias = await pool
      .request()
      .input("OFFSET", sql.Int, offset)
      .input("LIMIT", sql.Int, limit)
      .query(cQuerysSQL.getGuias);

    const total = await pool.request().query(cQuerysSQL.getCountGuias);
    const totalItems = total.recordset[0].total;

    return {
      guias: guias.recordset,
      totalItems,
      totalPages: Math.ceil(totalItems / limit),
    };
  } catch (error) {
    console.error("Error al listar las guias:", error.message);
    throw error;
  }
};

export const comprobarSiExisteGuia = async (serie, numero) => {
  try {
    const serieFormateada = serie.trim();

    const pool = await getConnection();

    const guia = await pool
      .request()
      .input("SERIEFAC", sql.VarChar, serieFormateada)
      .input("NUMFAC", sql.Int, numero)
      .query(cQuerysSQL.guia);

    if (guia.recordset.length === 0) {
      return null
    }
    else {
      return {
        guiaObtenida: guia.recordset[0]
      }
    }
  }
  catch (error) {
    console.error("Error al buscar la guia:", error.message);
    throw error;
  }
}
