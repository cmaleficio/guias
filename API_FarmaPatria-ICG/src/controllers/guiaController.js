import { getConnection, sql } from "../config/db.js";
import {
  getFacturaVenta,
  getAlbaranVenta,
  comprobarSiExisteAlbaran,
} from "../services/factura-service.js";
import {
  inicializarGuia,
  agregarDetalleGuiaDesc,
  aprobarGuia,
  anularGuia,
  comprobarSiExisteGuia,
  obtenerGuias,
  SicmAuthError,
  SicmError,
} from "../services/scim-service.js";
import { obtenerClienteFP } from "../services/clientes-proveedores-service.js";
import { resolverSicmArticulo } from "../services/catalogo-service.js";
import { cQuerysSQL } from "../querys/querysSQL.js";

const registrarGuia = async (
  numGuia,
  serie,
  numFactura,
  cliente,
  estatus,
  link,
  tipoDoc,
) => {
  const pool = await getConnection();
  await pool
    .request()
    .input("GUIA", sql.Int, numGuia)
    .input("SERIE", sql.VarChar, serie)
    .input("NUMERO", sql.VarChar, numFactura)
    .input("CLIENTE", sql.Int, cliente)
    .input("ESTATUS", sql.VarChar, estatus)
    .input("LINK", sql.VarChar, link)
    .input("TIPODOC", sql.VarChar, tipoDoc)
    .query(cQuerysSQL.insertarGuia);
};

const actualizarEstatusGuia = async (numGuia, estatus) => {
  const pool = await getConnection();
  await pool
    .request()
    .input("GUIA", sql.Int, numGuia)
    .input("ESTATUS", sql.VarChar, estatus)
    .query(cQuerysSQL.actualizarEstatusGuia);
};

const agregarProductoAGuia = async (idGuia, producto) => {
  return agregarDetalleGuiaDesc(
    idGuia,
    "0",
    producto.codBarras,
    producto.precioBs,
    producto.cantidad,
    producto.descripcion,
  );
};

const manejarError = (res, error, contexto) => {
  if (error instanceof SicmAuthError) {
    return res.status(error.statusCode || 401).json({
      ok: false,
      msg: "Error de autenticacion con SICM",
      error: error.message,
      tipo: "SICM_AUTH",
    });
  }
  if (error instanceof SicmError) {
    return res.status(error.statusCode || 502).json({
      ok: false,
      msg: "Error del servicio SICM",
      error: error.message,
      tipo: "SICM_ERROR",
    });
  }
  return res.status(500).json({
    ok: false,
    msg: "Error " + contexto,
    error: error.message,
    tipo: "INTERNAL",
  });
};

export class cGuiaController {
  static generarGuia = async (req, res) => {
    let idGuia = null;

    try {
      const { serie, numero, tipoDoc } = req.query;

      console.log("Parametros recibidos: ", req.query);

      if (!serie || !numero || !tipoDoc)
        return res
          .status(400)
          .json({ ok: false, msg: "Faltan datos para generar la guia" });

      const serieM = serie.toUpperCase();

      console.log("Iniciando genereacion de guia", serieM, numero, tipoDoc);

      const guia = await comprobarSiExisteGuia(serieM, numero);

      if (guia && guia.guiaObtenida.ESTATUS !== "Anulada") {
        return res.status(400).json({
          ok: false,
          msg: "Guia ya existe",
          guia: guia,
        });
      }

      if (tipoDoc === "F") {
        const albaran = await comprobarSiExisteAlbaran(serieM, numero);

        console.log("Albaran", albaran);

        if (albaran && albaran.exists === true && albaran.estatus !== "Anulada") {
          return res.status(400).json({
            ok: false,
            msg: "No se puede generar una guia para la factura porque el albaran ya tiene una guia creada",
            guia: albaran.guia,
          });
        } else {
          const factura = await getFacturaVenta(serieM, numero);

          if (!factura)
            return res
              .status(400)
              .json({ ok: false, msg: "Factura no encontrada en ICG" });

          if (factura.items.length === 0)
            return res
              .status(400)
              .json({ ok: false, msg: "Factura no tiene productos" });

          const rifCliente = factura.cliente.rifCliente;
          const codClienteICG = factura.cliente.codCliente;

          console.log(rifCliente);
          console.log(codClienteICG);

          const clienteFP = (await obtenerClienteFP(rifCliente));

          console.log(clienteFP);

          if (!clienteFP) {
            return res
              .status(400)
              .json({ ok: false, msg: "SICM del cliente no encontrado" });
          }

          const productosResueltos = [];

          for (const producto of factura.items) {
            const codSicm = await resolverSicmArticulo(producto.codArticulo, producto.refProveedor);
            productosResueltos.push({ ...producto, sicm: codSicm });
          }

          const productosPorDescripcion = productosResueltos.filter(p => !p.sicm);
          console.log("Productos con SICM:", productosResueltos.length - productosPorDescripcion.length);
          console.log("Productos sin SICM (se agregan por descripcion):", productosPorDescripcion);

          const docRef = serie + "-" + numero;
          idGuia = await inicializarGuia(clienteFP, factura.bultos, docRef, null);

          console.log("Guia inicializada: " + idGuia);

          for (const producto of productosResueltos) {
            await agregarProductoAGuia(idGuia, producto);
          }

          await registrarGuia(
            idGuia,
            serie,
            numero,
            codClienteICG,
            "Generada",
            "http://sicm.gob.ve/g_4cguia.php?id_guia=" + idGuia,
            "F",
          );

          res.json({
            ok: true,
            msg: "Guia generada exitosamente",
            guia: idGuia,
            link: "http://sicm.gob.ve/g_4cguia.php?id_guia=" + idGuia,
            productosPorDescripcion: productosPorDescripcion.map(p => ({
              codArticulo: p.codArticulo,
              descripcion: p.descripcion,
            })),
          });
        }
      } else {
        const albaran = await getAlbaranVenta(serieM, numero);

        if (!albaran)
          return res
            .status(400)
            .json({ ok: false, msg: "Albaran no encontrado" });

        const rifCliente = albaran.cliente.rifCliente;
        const codClienteICG = albaran.cliente.codCliente;

        const clienteFP = (await obtenerClienteFP(rifCliente));

        if (!clienteFP) {
          return res
            .status(400)
            .json({ ok: false, msg: "SICM del cliente no encontrado" });
        }

        const productosResueltos = [];

        for (const producto of albaran.items) {
          const codSicm = await resolverSicmArticulo(producto.codArticulo, producto.refProveedor);
          productosResueltos.push({ ...producto, sicm: codSicm });
        }

        const productosPorDescripcion = productosResueltos.filter(p => !p.sicm);
        console.log("Productos con SICM:", productosResueltos.length - productosPorDescripcion.length);
        console.log("Productos sin SICM (se agregan por descripcion):", productosPorDescripcion);

        const docRef = serie + "-" + numero;
        idGuia = await inicializarGuia(clienteFP, albaran.bultos, docRef, null);

        console.log("Guia inicializada: " + idGuia);

        for (const producto of productosResueltos) {
          await agregarProductoAGuia(idGuia, producto);
        }

        await registrarGuia(
          idGuia,
          serie,
          numero,
          codClienteICG,
          "Generada",
          "http://sicm.gob.ve/g_4cguia.php?id_guia=" + idGuia,
          "A",
        );

        res.json({
          ok: true,
          msg: "Guia generada exitosamente",
          guia: idGuia,
          link: "http://sicm.gob.ve/g_4cguia.php?id_guia=" + idGuia,
          productosPorDescripcion: productosPorDescripcion.map(p => ({
            codArticulo: p.codArticulo,
            descripcion: p.descripcion,
          })),
        });
      }
    } catch (error) {
      console.error("Error generando guia:", error);

      if (idGuia) {
        try {
          console.log("Intentando anular guia incompleta " + idGuia + "...");
          await anularGuia(idGuia);
          await actualizarEstatusGuia(idGuia, "Anulada");
        } catch (e) {
          console.error("Error anulando guia:", e.message);
        }
      }

      manejarError(res, error, "generando guia");
    }
  };

  static anularGuiaManual = async (req, res) => {
    try {
      const { idGuia } = req.query;

      if (!idGuia) {
        return res
          .status(400)
          .json({ ok: false, msg: "Debe indicar el numero de guia" });
      }

      console.log("Anulando guia: ", idGuia);

      const resultado = await anularGuia(idGuia);

      await actualizarEstatusGuia(idGuia, "Anulada");

      res.json({ ok: true, msg: "Guia anulada exitosamente", resultado });
    } catch (error) {
      console.error("Error anulando guia:", error);
      manejarError(res, error, "anulando guia");
    }
  };

  static aprobarGuiaManual = async (req, res) => {
    try {
      const { idGuia } = req.query;

      if (!idGuia) {
        return res
          .status(400)
          .json({ ok: false, msg: "Debe indicar el numero de guia" });
      }

      console.log("Aprobando guia: ", idGuia);

      const resultado = await aprobarGuia(idGuia);

      await actualizarEstatusGuia(idGuia, "Aprobada");

      res.json({ ok: true, msg: "Guia aprobada exitosamente", resultado });
    } catch (error) {
      console.error("Error aprobando guia:", error);
      manejarError(res, error, "aprobando guia");
    }
  };

  static listarGuias = async (req, res) => {
    try {
      const page = parseInt(req.query.page) || 1;
      const limit = parseInt(req.query.limit) || 40;

      const resultado = await obtenerGuias(page, limit);

      res.status(200).json({
        ok: true,
        guias: resultado.guias,
        page,
        limit,
        totalItems: resultado.totalItems,
        totalPages: resultado.totalPages,
      });
    } catch (error) {
      console.error("Error al listar guias:", error);
      res.status(500).json({ ok: false, msg: "Error al listar guias" });
    }
  };
}
