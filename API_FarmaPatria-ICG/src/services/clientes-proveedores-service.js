import { getConnection, sql } from "../config/db.js";
import { cCliente, cProveedor } from "../models/clientes-proveedores.js";
import { cQuerysSQL } from "../querys/querysSQL.js";
import { verificarRif, SicmAuthError } from "./scim-service.js";

/**
 * @param {number} codCliente
 * @returns {Promise<cCliente|null>}
 */

let estadoSincronizacion = {
  ejecutando: false,
  progreso: 0,
  total: 0,
  ultimoMensaje: "Esperando inicio...",
};

const timer = (ms) => new Promise((res) => setTimeout(res, ms));

const mapearCliente = async (codCliente, rif, scim, nombreCliente, estatus) => {
  const pool = await getConnection();
  await pool
    .request()
    .input("CODIGO", sql.Int, codCliente)
    .input("RIF", sql.VarChar, rif)
    .input("SICM", sql.VarChar, scim)
    .input("NOMBRE", sql.VarChar, nombreCliente)
    .input("ESTATUS", sql.VarChar, estatus)
    .query(cQuerysSQL.insertarMapeoCliente);
  return true;
};

// Respaldo cuando el SICM del gobierno no devuelve nada para un cliente:
// ICG ya trae un codigo SICM cargado manualmente en CLIENTESCAMPOSLIBRES
// para varios clientes -- se usa como segunda fuente antes de rendirse.
const obtenerSicmCamposLibres = async (codCliente) => {
  const pool = await getConnection();
  const result = await pool
    .request()
    .input("CODCLIENTE", sql.Int, codCliente)
    .query(cQuerysSQL.getSicmCamposLibresCliente);
  const valor = result.recordset[0]?.SICM;
  return valor && valor.trim() !== "" ? valor.trim() : null;
};

// Devuelve true si se encontro un SICM (por el gobierno o por CamposLibres);
// false si no esta en ninguno de los dos, en cuyo caso el CODSICM queda null.
const resolverConCamposLibres = async (codCliente, rifFinal, nombreFinal, motivoFallo) => {
  const sicmRespaldo = await obtenerSicmCamposLibres(codCliente);
  if (sicmRespaldo) {
    await mapearCliente(codCliente, rifFinal, sicmRespaldo, nombreFinal, "ENCONTRADO (CAMPOS LIBRES)");
    return true;
  }
  await mapearCliente(codCliente, rifFinal, null, nombreFinal, motivoFallo);
  return false;
};

const mapearProveedor = async (
  codProveedor,
  rif,
  scim,
  nombreProveedor,
  estatus
) => {
  const pool = await getConnection();
  await pool
    .request()
    .input("CODIGO", sql.Int, codProveedor)
    .input("RIF", sql.VarChar, rif)
    .input("SICM", sql.VarChar, scim)
    .input("NOMBRE", sql.VarChar, nombreProveedor)
    .input("ESTATUS", sql.VarChar, estatus)
    .query(cQuerysSQL.insertarMapeoProveedor);
  return true;
};

// Mismo respaldo que resolverConCamposLibres, pero leyendo PROVEEDORESCAMPOSLIBRES.CODSICM.
const obtenerSicmCamposLibresProveedor = async (codProveedor) => {
  const pool = await getConnection();
  const result = await pool
    .request()
    .input("CODPROVEEDOR", sql.Int, codProveedor)
    .query(cQuerysSQL.getSicmCamposLibresProveedor);
  const valor = result.recordset[0]?.CODSICM;
  return valor && valor.toString().trim() !== "" ? valor.toString().trim() : null;
};

const resolverProveedorConCamposLibres = async (codProveedor, rifFinal, nombreFinal, motivoFallo) => {
  const sicmRespaldo = await obtenerSicmCamposLibresProveedor(codProveedor);
  if (sicmRespaldo) {
    await mapearProveedor(codProveedor, rifFinal, sicmRespaldo, nombreFinal, "ENCONTRADO (CAMPOS LIBRES)");
    return true;
  }
  await mapearProveedor(codProveedor, rifFinal, null, nombreFinal, motivoFallo);
  return false;
};

export const sincronizador = async (tipo) => {
  if (estadoSincronizacion.ejecutando) {
    return {
      iniciado: false,
      mensaje: "Ya se estÃ¡ ejecutando la sincronizaciÃ³n",
    };
  }

  estadoSincronizacion.ejecutando = true;
  estadoSincronizacion.progreso = 0;
  estadoSincronizacion.ultimoMensaje = "Inicianco sincronizaciÃ³n...";

  ejecutarSincronizacion(tipo).catch((error) => {
    console.error("Error en sincronizaciÃ³n:", error.message);
    estadoSincronizacion.ejecutando = false;
    estadoSincronizacion.ultimoMensaje =
      "Error en sincronizaciÃ³n: " + error.message;
  });

  return {
    iniciado: true,
    mensaje: "SincronizaciÃ³n iniciada en segundo plano",
  };
};

export const sincronizadorProveedores = async () => {
  if (estadoSincronizacion.ejecutando) {
    return {
      iniciado: false,
      mensaje: "Ya se estÃ¡ ejecutando la sincronizaciÃ³n",
    };
  }

  estadoSincronizacion.ejecutando = true;
  estadoSincronizacion.progreso = 0;
  estadoSincronizacion.ultimoMensaje =
    "Inicianco sincronizaciÃ³n de proveedores...";

  ejecutarSincronizacion().catch((error) => {
    console.error("Error en sincronizaciÃ³n:", error.message);
    estadoSincronizacion.ejecutando = false;
    estadoSincronizacion.ultimoMensaje =
      "Error en sincronizaciÃ³n: " + error.message;
  });

  return {
    iniciado: true,
    mensaje: "SincronizaciÃ³n iniciada en segundo plano",
  };
};

const ejecutarSincronizacion = async (tipo) => {
  const BATCH_SIZE = 50;
  let terminar = false;

  console.log("Iniciando bucle...");

  while (!terminar && estadoSincronizacion.ejecutando) {
    try {
      let resultado;
      if (tipo === "clientes") {
        resultado = await sincronizarClientes(BATCH_SIZE);
      } else {
        resultado = await sincronizarProveedores(BATCH_SIZE);
      }

      estadoSincronizacion.progreso += resultado.procesados || 0;
      estadoSincronizacion.ultimoMensaje = `Total procesados: ${estadoSincronizacion.progreso}. Ãšltimo lote: ${resultado.exitosos} / ${resultado.fallidos}.`;

      console.log(`Lote terminado: ${estadoSincronizacion.ultimoMensaje}`);

      if (resultado.fin || resultado.procesados === 0) {
        terminar = true;
        estadoSincronizacion.ejecutando = false;
        estadoSincronizacion.ultimoMensaje =
          "SincronizaciÃ³n finalizada correctamente.";
        console.log("Trabajo terminado.");
      } else {
        await timer(2000);
      }
    } catch (error) {
      console.error("Error en bucle principal:", error);
      terminar = true;
      estadoSincronizacion.ejecutando = false;
      estadoSincronizacion.ultimoMensaje =
        "Error en sincronizaciÃ³n: " + error.message;
    }
  }
};

export const sincronizarClientes = async (cantidad) => {
  let reporte = {
    procesados: 0,
    exitosos: 0,
    fallidos: 0,
    fin: false,
  };

  let pool;

  try {
    pool = await getConnection();

    const clientes = await pool
      .request()
      .input("LIMIT", sql.Int, cantidad)
      .query(cQuerysSQL.getClientesSinMapear);

    const lista = clientes.recordset;

    if (!lista || lista.length === 0) {
      return {
        ...reporte,
        fin: true,
        mensaje: "No hay clientes para sincronizar",
      };
    }

    // Lotes con concurrencia limitada en vez de un item a la vez -- CODCLIENTE
    // ya viene en `lista` (getClientesSinMapear), asi que no hace falta volver
    // a consultarlo por separado como antes (esa consulta redundante era la
    // unica razon de ser del bloque `if (!clienteICG...)`, que ademas cortaba
    // TODO el lote entero ante un solo item fallido -- ya no aplica).
    const CONCURRENCY = 5;
    for (let i = 0; i < lista.length; i += CONCURRENCY) {
      const chunk = lista.slice(i, i + CONCURRENCY);

      await Promise.all(chunk.map(async (cliente) => {
        const { CODCLIENTE, FORMATRIF, NOMBRECLIENTE } = cliente;

        console.log(`Procesando cliente: ${CODCLIENTE} - ${NOMBRECLIENTE}`);
        console.log(`RIF: ${FORMATRIF}`);

        try {
          const resultadoSoap = await verificarRif(FORMATRIF);

          const rifFinal = (
            resultadoSoap.rifConsultado ||
            FORMATRIF ||
            ""
          ).trim();

          const sicmFinal = resultadoSoap.cod_sicm || null;

          const nombreFinal = (
            resultadoSoap.nombre ||
            NOMBRECLIENTE ||
            "Sin Nombre"
          ).trim();

          if (resultadoSoap.ok) {
            await mapearCliente(
              CODCLIENTE,
              rifFinal,
              sicmFinal,
              nombreFinal,
              "ENCONTRADO "
            );
            reporte.exitosos++;
          } else if (await resolverConCamposLibres(CODCLIENTE, rifFinal, nombreFinal, "NO ENCONTRADO")) {
            reporte.exitosos++;
          } else {
            reporte.fallidos++;
          }
        } catch (error) {
          console.error(
            `Error al procesar cliente ${CODCLIENTE}: ${error.message}`
          );
          if (error instanceof SicmAuthError) {
            throw error;
          }
          // Si no se deja constancia aqui, este cliente nunca sale de
          // getClientesSinMapear y vuelve a aparecer en cada lote sin fin.
          try {
            const motivo = `ERROR SICM: ${String(error.message || error).substring(0, 200)}`;
            if (await resolverConCamposLibres(CODCLIENTE, FORMATRIF, NOMBRECLIENTE || "Sin Nombre", motivo)) {
              reporte.exitosos++;
            } else {
              reporte.fallidos++;
            }
          } catch (errWrite) {
            console.error(
              `No se pudo registrar el error del cliente ${CODCLIENTE}: ${errWrite.message}`
            );
            reporte.fallidos++;
          }
        }

        reporte.procesados++;
      }));

      if (i + CONCURRENCY < lista.length) {
        await timer(200);
      }
    }
  } catch (error) {
    console.error("Error en sincronizarClientes:", error.message);
    return { ...reporte, fin: true, error: error.message };
  }

  return reporte;
};

export const sincronizarProveedores = async (cantidad) => {
  let reporte = {
    procesados: 0,
    exitosos: 0,
    fallidos: 0,
    fin: false,
  };
  let pool;

  try {
    pool = await getConnection();
    const proveedores = await pool
      .request()
      .input("LIMIT", sql.Int, cantidad)
      .query(cQuerysSQL.getProveedoresSinMapear);

    const lista = proveedores.recordset;

    if (!lista || lista.length === 0) {
      return {
        ...reporte,
        fin: true,
        mensaje: "No hay proveedores para sincronizar",
      };
    }

    const CONCURRENCY = 5;
    for (let i = 0; i < lista.length; i += CONCURRENCY) {
      const chunk = lista.slice(i, i + CONCURRENCY);

      await Promise.all(chunk.map(async (proveedor) => {
        const { CODPROVEEDOR, FORMATRIF, NOMPROVEEDOR } = proveedor;

        console.log(`Procesando proveedor: ${CODPROVEEDOR} - ${NOMPROVEEDOR}`);
        console.log(`RIF: ${FORMATRIF}`);

        try {
          const resultadoSoap = await verificarRif(FORMATRIF);

          const rifFinal = (
            resultadoSoap.rifConsultado ||
            FORMATRIF ||
            ""
          ).trim();

          const sicmFinal = resultadoSoap.cod_sicm || null;

          const nombreFinal = (
            resultadoSoap.nombre ||
            NOMPROVEEDOR ||
            "Sin Nombre"
          ).trim();

          if (resultadoSoap.ok) {
            await mapearProveedor(
              CODPROVEEDOR,
              rifFinal,
              sicmFinal,
              nombreFinal,
              "ENCONTRADO "
            );
            reporte.exitosos++;
          } else if (await resolverProveedorConCamposLibres(CODPROVEEDOR, rifFinal, nombreFinal, "NO ENCONTRADO")) {
            reporte.exitosos++;
          } else {
            reporte.fallidos++;
          }
        } catch (error) {
          console.error(
            `Error al procesar proveedor ${CODPROVEEDOR}: ${error.message}`
          );
          if (error instanceof SicmAuthError) {
            throw error;
          }
          // Si no se deja constancia aqui, este proveedor nunca sale de
          // getProveedoresSinMapear y vuelve a aparecer en cada lote sin fin.
          try {
            const motivo = `ERROR SICM: ${String(error.message || error).substring(0, 200)}`;
            if (await resolverProveedorConCamposLibres(CODPROVEEDOR, FORMATRIF, NOMPROVEEDOR || "Sin Nombre", motivo)) {
              reporte.exitosos++;
            } else {
              reporte.fallidos++;
            }
          } catch (errWrite) {
            console.error(
              `No se pudo registrar el error del proveedor ${CODPROVEEDOR}: ${errWrite.message}`
            );
            reporte.fallidos++;
          }
        }

        reporte.procesados++;
      }));

      if (i + CONCURRENCY < lista.length) {
        await timer(200);
      }
    }
  } catch (error) {
    console.error("Error en sincronizadorProveedores:", error.message);
    return { ...reporte, fin: true, error: error.message };
  }

  return reporte;
};

export const obtenerEstadoSincronizacion = () => {
  return estadoSincronizacion;
};

export const getCliente = async (codCliente) => {
  try {
    const pool = await getConnection();
    const clientes = await pool
      .request()
      .input("CODCLIENTE", sql.Int, codCliente)
      .query(cQuerysSQL.getCliente);
    return clientes.recordset.map((cliente) => new cCliente(cliente));
  } catch (error) {
    console.error("Error en getCliente:", error.message);
    throw error;
          }
  }
};

export const obtenerClienteFP = async (rif) => {
  try {
    const pool = await getConnection();
    const cliente = await pool
      .request()
      .input("RIF", sql.VarChar, rif)
      .query(cQuerysSQL.obtenerClienteFP);
    return cliente.recordset[0]?.CODSICM;
  } catch (error) {
    console.error("Error en obtenerClienteFP:", error.message);
    throw error;
          }
  }
};

export const getClientes = async (page, limit) => {
  try {
    const pool = await getConnection();
    const offset = (page - 1) * limit;

    const clientes = await pool
      .request()
      .input("OFFSET", sql.Int, offset)
      .input("LIMIT", sql.Int, limit)
      .query(cQuerysSQL.getClientes);

    const totalClientes = await pool
      .request()
      .query(cQuerysSQL.getCountClientes);
    const totalRecords = totalClientes.recordset[0].total;

    return {
      clientes: clientes.recordset.map((cliente) => new cCliente(cliente)),
      totalItems: totalRecords,
      totalPages: Math.ceil(totalRecords / limit),
      currentPage: page,
      limit,
    };
  } catch (error) {
    console.error("Error en getClientes:", error.message);
    throw error;
          }
  }
};

export const getProveedores = async (page, limit) => {
  try {
    const pool = await getConnection();
    const offset = (page - 1) * limit;

    const proveedores = await pool
      .request()
      .input("OFFSET", sql.Int, offset)
      .input("LIMIT", sql.Int, limit)
      .query(cQuerysSQL.getProveedores);

    const totalProveedores = await pool
      .request()
      .query(cQuerysSQL.getCountProveedores);
    const totalRecords = totalProveedores.recordset[0].total;

    return {
      proveedores: proveedores.recordset.map(
        (proveedor) => new cProveedor(proveedor)
      ),
      totalItems: totalRecords,
      totalPages: Math.ceil(totalRecords / limit),
      currentPage: page,
      limit,
    };
  } catch (error) {
    console.error("Error en getProveedores:", error.message);
    throw error;
          }
  }
};

export const getProveedor = async (codProveedor) => {
  try {
    const pool = await getConnection();
    const proveedores = await pool
      .request()
      .input("CODPROVEEDOR", sql.Int, codProveedor)
      .query(cQuerysSQL.getProveedor);
    return proveedores.recordset.map((proveedor) => new cProveedor(proveedor));
  } catch (error) {
    console.error("Error en getProveedores:", error.message);
    throw error;
          }
  }
};

