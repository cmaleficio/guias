import { Router } from "express";
import { cGuiaController } from "../controllers/guiaController.js";

const router = Router();

router.post("/generar", cGuiaController.generarGuia);
router.post("/anular", cGuiaController.anularGuiaManual);
router.post("/aprobar", cGuiaController.aprobarGuiaManual);
router.get("/listar", cGuiaController.listarGuias);

export default router;
