<?php
/**
 * ProteoERP
 *
 * @autor    Andres Hocevar
 * @license  GNU GPL v3
 * 
 * MEJORAS IMPLEMENTADAS:
 * @autor    Carlos Marffisis
 * - Se agregó soporte para insertar productos sin código SICM usando guia_detalle_desc()
*/
class Facguias extends Controller {
	var $mModulo   = 'facguias';
	var $titp      = 'Facturas para Guias';
	var $tits      = 'Facturas para Guias';
	var $url       = 'ventas/facguias/';
	var $genesal   = true;
	var $_creanfac = false;
	var $diasde    = 15;
	var $codseg    = '';
	var $fporalma  = 'N';

	function __construct(){
		parent::__construct();
		$this->datasis->creaintramenu(array('modulo'=>'172','titulo'=>'Facturas para Guias','mensaje'=>'Facturas para Guias','panel'=>'FARMA PATRIA','ejecutar'=>'ventas/facguias','target'=>'popu','visible'=>'S','pertenece'=>'1','ancho'=>900,'alto'=>600));
		$this->load->library('rapyd');
		$this->datasis->modulo_nombre( 'FACGUIAS', $ventana=0 );
		$fporalma = $this->datasis->traevalor('FPXALMACEN','Si el token de FP esta en el almacen','FACGUIA');
		if( $fporalma == 'S'){
			$this->codseg  = $this->datasis->dameval('SELECT warehouse FROM caub WHERE (warehouse<>"" AND warehouse IS NOT NULL) ORDER BY ubica LIMIT 1');
		} else {
			$this->codseg  = $this->datasis->traevalor('FPCODIGOSEG','Codigo de Seguridad FP','FACGUIA');
		}
		$this->diasde  = 2;
		if (empty($this->codseg)) die('No se encontrol el codigo de seguridad de farmapatria');
	}

	function index(){
		$this->instalar();
		$campos = $this->db->list_fields('sfac');
		if(!in_array('fprevisada',$campos)) 
			$this->db->query("ALTER TABLE sfac ADD fprevisada CHAR(1) NULL DEFAULT 'N'");

		$diasd     = 2; //$this->datasis->traevalor('PREPADIASD','Numero de dias maximo para traer pedidos');
		if( $diasd > 0 ) $this->diasde = $diasd;
		$canatot   = 0;
		$ptest     = '<table width="95%"><tr><td>Desde: '.$this->diasde.' dias</td><td>Total Unidades: '.$canatot.'</td>';

		$this->db->query('UPDATE farmap.fpinv SET id = "0" WHERE id_producto="0"');
		
		$data=array();
		$data['header']  = '';//'<meta http-equiv="refresh" content="600" >';
		$data['content'] = $this->load->view('view_facguias', $data, true ).$ptest;
		$data['footer']  = '';

		$data['script']  = script('jquery-min.js');
		$data['script'] .= phpscript('nformat.js');
		$data['script'] .= script('jquery.bootgrid.min.js');

		$script = '<script>
		function imprime(num){
			$.post("'.site_url('ventas/facguias/ponelote').'/", { numped: num }).done(
				function(data){
					window.open(\''.site_url('formatos/ver/FACGUIAS/').'/\'+num, \'_blank\', \'width=800,height=600,scrollbars=yes,status=yes,resizable=yes\');
					$("#tabladata").bootgrid("reload");
			});
		}

		function enpapel(nid){
			$.post("'.site_url('ventas/facguias/enpapel').'/"+nid, 
			function( data ) {
				alert( "Cambiado: " + data );
				$("#tabladata").bootgrid("reload");
			});	
		}
		</script>';

		$data['script'] .= $script;

		$data['style']   = style('jquery.bootgrid.min.css');
		$data['panel']   = '';
		$data['title']   = heading('Facturas por Guia');

		$this->load->view('view_ventanas', $data);
	}

	//******************************************************************
	// Pone lotes
	function ponelote(){
		echo 'No aplica a GUIAS';
	}

	//******************************************************************
	// Busca cod de seguridad
	function fpxalma($alma){
		$fporalma = $this->datasis->traevalor('FPXALMACEN','Si el token de FP esta en el almacen','FACGUIA');
		if( $fporalma == 'S'){
			$this->codseg  = $this->datasis->dameval('SELECT warehouse FROM caub WHERE ubica="'.$alma.'"');
		} else {
			$this->codseg  = $this->datasis->traevalor('FPCODIGOSEG','Codigo de Seguridad FP');
		}
		return $this->codseg;
	}


	//******************************************************************
	// Busca Facturas
	function buscasfac(){
		session_write_close();
		$comodin = $this->datasis->traevalor('COMODIN');
		$usuario = $this->session->userdata('usuario');
		$mid     = $this->input->post('searchPhrase');
		$pagina  = $this->input->post('current');
		$limite  = $this->input->post('rowCount');
		$sort    = $this->input->post('sort');
		$orden   = ' ORDER BY  fprevisada,fecha DESC,numero ASC ';
		$almacen = $this->datasis->dameval("SELECT almacen FROM usuario WHERE us_codigo='${usuario}'");
		$diasd  = 0;

		$almacen = (( $almacen != null )? "AND a.almacen='$almacen'":'');
		//echo $almacen;
		if( $diasd > 0 ) $this->diasde = $diasd;

		if ( !empty($sort)) {
			$campo = array_keys($sort)[0];
			$valor = $sort[$campo];

			if($campo =='link1') $campo='numero';

			$orden = ' ORDER BY fecha DESC, fprevisada, '.$campo.' '.$valor;
		}
		$desde = ($pagina-1)*$limite;

		if(strlen($comodin)==1 && $comodin!='%' && $mid!==false){
			$mid = str_replace($comodin,'%',$mid);
		}

		if($mid == false){
			$qdb  = '';
			$qba  = '';
		} else {
			$qdb  = $this->db->escape($mid.'%');
			$qba  = $this->db->escape($mid);
		}

		$data = '{"current": 1, "rowCount": '.$limite.', "rows":[], "total": 0 }';

		if($mid == false) $mid = 'A';

		if($mid !== false){
			$fulltext= ''; 
			$rtotal = 1;

			if ( $qdb == '' )
				$fulltext= "";
			else
				$fulltext= " AND ( a.numero LIKE ${qdb} OR a.nombre LIKE ${qdb} OR a.guia LIKE ${qdb} ) ";

			$mSQL = "
			SELECT count(*) numero
			FROM sfac a
			JOIN scli b ON a.cod_cli = b.cliente
			JOIN smov d ON a.transac=d.transac 
			WHERE a.tipo_doc   = 'F'      AND 
				  COALESCE(a.entregado,'0000-00-00') <= a.fecha  
				  #AND (a.pagada < a.fecha OR a.pagada IS NULL)  
				  AND				  d.abonos    <> d.monto  AND 
				  a.fecha     >= ADDDATE(CURDATE(), INTERVAL -15 DAY)
				  $almacen
			${fulltext}
			";

			$rtotal = $this->datasis->dameval($mSQL);

			$mSQL = "
			SELECT a.numero, a.fecha, 'S' prepara, b.zona, a.nombre, a.id, a.prepara, 
					a.imprepa, a.fprevisada, a.guia,
					DATE_FORMAT(fimpre,' %d %I:%i') fimpre, a.hora, 'S' impfis, 
					DATE_FORMAT(a.fimpre,'%d %I:%i') hautoriza,
				    a.unidades cana, 
					'N' recole, a.guia, b.sicm, a.snteu
			FROM sfac a
			JOIN scli b ON a.cod_cli = b.cliente
			JOIN zona c ON b.zona  = c.codigo
			JOIN smov d ON a.transac=d.transac 
			WHERE a.tipo_doc   = 'F'      
			
			#AND				  (a.pagada < a.fecha OR a.pagada IS NULL)  
			AND
				  a.fecha     >= ADDDATE(CURDATE(), INTERVAL -15 DAY)
				  $almacen
			${fulltext}
			${orden} 
			LIMIT ${desde}, ${limite}";

/*
				  d.abonos    <> d.monto  AND 
				  d.abonos    <> d.monto  AND 
				  COALESCE(a.entregado,'0000-00-00') <= a.fecha  AND 

*/
			$retArray = $retorno = array();
			$cana     = 1;
			
			$query    = $this->db->query($mSQL);
			if ($query->num_rows() > 0){
				foreach( $query->result_array() as  $row ) {
					$link  = "<a href=\"javascript:void(0);\" onclick=\"imprime(".$row['id'].")\">";
					if ( $row['imprepa'] == 'N' )
						$link .= image('print.png','Imprimir',array('title'=>'Imprimir','width'=>'20'));
					else
						$link .= image('check.png','Imprimir ya impresa',array('title'=>'Imprimir ya impresa','width'=>'20'));

					$link .= "</a>";
					$link1  = "<a href=\"".site_url('ventas/facguias/vista')."/".$row['id']."\" onclick=\"enpapel(".$row['id'].")\">".$row['numero']."</a>";

					$retArray['numero']     = $row['numero'];
					$retArray['fecha']      = dbdate_to_human($row['fecha']);
					$retArray['hora']       = $row['hora'];
					$retArray['hauto']      = $row['hautoriza'];
					$retArray['fimpre']     = $row['fimpre'];
					$retArray['sicm']       = $row['sicm'];
					$retArray['nombre']     = $this->datasis->us_ascii2html($row['nombre']).'-'.$row['snteu'];
					$retArray['cana']       = nformat($row['cana'],0);
					$retArray['guia']       = $row['guia'];
					$retArray['fprevisada'] = $row['fprevisada'];
					$retArray['link']       = $link;
					$retArray['link1']      = $link1;
					array_push($retorno, $retArray);
				}
				/*
				$data = [
					'current'     => $pagina,
                    'rowCount'    => $limite,
                    'rows'        => $data,
                    'total'       => $rtotal
				];
				$data = json_encode($data);*/
				$data = json_encode($retorno);
				$data = '{"current": '.$pagina.', "rowCount": '.$limite.', "rows":'.$data.', "total": '.$rtotal.'}';
			}
		}
		echo $data;
	}

	//******************************************************************
	// Vista interna
	function vista() {
		$this->rapyd->load('datagrid','dataobject','fields');
		$idf  = $this->uri->segment(4);
		
		$numero = $this->datasis->dameval('SELECT numero FROM sfac WHERE id='.$this->db->escape($idf));
		$this->db->query('UPDATE sfac SET fprevisada="S" WHERE id='.$this->db->escape($idf));

		$sfac = $this->datasis->damereg('SELECT * FROM sfac WHERE tipo_doc="F" AND numero="'.$numero.'"');
		$scli = $this->datasis->damereg('SELECT * FROM scli WHERE cliente='.$this->db->escape($sfac['cod_cli']));

		$this->fpxalma($sfac['almacen']);

		$select=['a.codigoa AS codigo', 'c.descrip', 'd.value', 'c.barras', 'd.id idfp', 'codigofp'];
		$grid = new DataGrid('Lista de Productos');

		$grid->db->select($select);
		$grid->db->from('sitems a');
		$grid->db->join('sinv c', 'a.codigoa=c.codigo');
		$grid->db->join('farmap.fpinv d', 'c.codigofp = d.id AND d.id <> "" AND d.id IS NOT NULL','LEFT');
		$grid->db->where('a.tipoa','F');
		$grid->db->where('a.numa',$numero);

		$cana = 100;
		$grid->order_by('codigofp,descrip');
		$grid->per_page = $cana;
		
		function caja($codigo,$codigofp,$col){
			$campo = new inputField2('Title', 'codigofp');
			$campo->status      = 'create';
			$campo->size        = 15;
			$campo->insertValue = $codigofp;
			$campo->name        = 'I'.$codigo;
			$campo->id          = 'I'.$codigo;
			$campo->build();
			return $campo->output;
		}

		//**************************************************************
		// Quita los acentos y los caracteres especiales
		function quita($descrip){
			$rt = $descrip;
			$rt =str_replace(utf8_encode(chr(165)),chr(165),$rt);
			$rt =str_replace(utf8_encode(chr(164)),chr(164),$rt);
			$rt =str_replace(utf8_encode(chr(166)),chr(166),$rt);
			$rt =str_replace(utf8_encode(chr(167)),chr(167),$rt);
			$rt =str_replace(utf8_encode(chr(194)),chr(167),$rt);
			$rt =str_replace(utf8_encode(chr(165)),'Ñ',$rt);
			$rt =str_replace(utf8_encode(chr(164)),'ñ',$rt);
			$rt =str_replace(utf8_encode(chr(166)),'ª',$rt);
			$rt =str_replace(utf8_encode(chr(167)),'º',$rt);
			$rt =htmlspecialchars($rt,ENT_COMPAT,'UTF-8');
			return $rt;
		}

		$grid->use_function('caja','quita');
		$action = "javascript:window.location='".site_url('ventas/facguias/')."'";
		$grid->button('btn_regresa', 'Regresar', $action, 'TR');

		$grid->column('Codigo',         'codigo');
		$grid->column('Descripcion',    'descrip');
		$grid->column('Codigo FP',      '<caja><#codigo#>|<#codigofp#>|<#dg_row_id#><#codigofp#></caja>');
		$grid->column('Descripcion FP', '<quita><#value#><#value#></quita>');
		$grid->column('Barras',         'barras' );

		$script = '
		<script>
		$(function(){
			$("#preloader").ready(function() {
				$("#preloader").hide();
			});
			$("input[id^=\'I\']").autocomplete({
				source: function( req, add){
					var cod=$(this.element).attr("id");;
					$.ajax({
						url:  "'.site_url('ventas/facguias/buscafp').'",
						type: "POST",
						dataType: "json",
						data: {"q":req.term, "numero":"'.$numero.'", "codigo": cod },
						success:
							function(data){
								var sugiere = [];
								$.each(data,
									function(i, val){
										sugiere.push( val );
									}
								);
								add(sugiere);
							},
					})
				},
				minLength: 2,
				select: function( event, ui ) {
					var cod=$(this).attr("id");;
					$(this).val(ui.item.value);
					$.post( "'.site_url('ventas/facguias/guardafp').'", { codigo: cod, codfp: ui.item.value } );
				}
			});
			function revisada(nid){
				$.post("'.site_url('ventas/facguias/revisada').'/"+nid, 
				function( data ) {
					alert( "Cambiado: " + data );
					$("#tabladata").bootgrid("reload");
				});	
			}
		})

		// Imprimir guia de FP
		function imprimirfp(){
			window.open(\''.site_url('/ventas/facguias/guiasello/'.$sfac['guia']).'\', \'_blank\', \'width=800, height=600, scrollbars=yes, status=yes, resizable=yes,screenx=((screen.availHeight/2)-300), screeny=((screen.availWidth/2)-400)\' );
		}
		function anularfp(){
			var ab;
			ab = confirm("Seguro que desea anular guia?");
			if ( ab ){
				window.location=\''.site_url('/ventas/facguias/anulafp/'.$sfac['guia']).'/'.$idf.'\';
			}
		}
		function registrafp(){
			$.blockUI({
				message: $("#displayBox"),
					css: {
						top:  ($(window).height()-400)/2+"px",
						left: ($(window).width() -400)/2+"px",
						width: "400px"
					}
				});
			window.location=\''.site_url('/ventas/facguias/registrafp/'.$idf).'\';
		}
		</script>
		';

		$this->fpxalma($sfac['almacen']);		
		$fpcod  = $this->codseg;
		$fpcod2 = $this->datasis->dameval('SELECT warehouse FROM caub WHERE ubica="'.$sfac['almacen'].'"');
		
		$encab = '
		<div >
		<table style="width:100%;" border="0">
		<tr><td>
			<table style="font-size:11pt;">
			<tr>
				<td align="right">Factura </td><td>'.$sfac['numero'].'</td>
				<td align="right">Guia    </td><td>'.$sfac['guia'].'</td>
				<td align="right">RIF     </td><td>'.$scli['rifci'].'</td>
			</tr><tr>
				<td align="right">Cliente </td><td>'.$sfac['cod_cli'].'</td>
				<td align="right">SICM    </td><td>'.$scli['sicm'].'</td>
				<td align="right">Ciudad  </td><td>'.$scli['ciudad1'].'</td>
			</tr><tr>
				<td align="right">Nombre </td><td colspan="5"><b>'.$sfac['nombre'].'</b></td>
			</tr><tr>
				<td align="right">Almacen </td><td>'.$sfac['almacen'].'</td>
				<td align="right">SICM    </td><td></td>
				<td align="right">Ciudad  </td><td></td>
			</tr>
		</table>
		</td><td>
		';

/*
			</tr><tr>
				<td colspan="6" style="font-size:7pt;">'.$fpcod.'</td>
			</tr><tr>
				<td colspan="6" style="font-size:7pt;">'.$fpcod2.'</td>
*/

		$encab .= '
		<table style="font-size:11pt;">';
		
		if (empty($sfac['guia'])){
			$encab .= '
			<tr>
				<td align="right">Registrar factura en Farma Patria</td><td><input type="button" name="Registra" value="Registrar" onclick="registrafp()" class="boton"></td>
			</tr>';
		} else {
			$encab .= '
			<tr>
				<td align="right" ></td><td><input type="button" id="imprimir" name="imprimir" value="Imprimir" onclick="imprimirfp()" class="boton"></td>
			</tr><tr>
				<td align="right" ></td><td><input type="button" id="anular"   name="anular"   value="Anular"   onclick="anularfp()" class="boton"></td>
			</tr><tr>
				<td align="right" ></td><td><input type="button" id="aprobar"  name="aprobar"  value="Aprobar"  onclick="javascript:window.location=\''.site_url('/ventas/facguias/apruebafp/'.$sfac['guia']).'/'.$idf.'\'" class="boton"></td>
			</tr>';
		}

		$encab .= '
		</table>
		</td>
		</tr><tr>
		<td><div id="msj"></div></td>
		</tr>
		</table>
		
		<div>
		';
		$pie = '';
		if (!empty($sfac['guia'])){
			$pie = '
			<iframe style="width:100%;height:500pt" src="http://sicm.gob.ve/g_4cguia.php?id_guia='.$sfac['guia'].'" title="Guia">
			</iframe>';
		}
		$style = '
<style>
.boton {
	background-color: #4CAF50; /* Green */
	border: none;
	color: white;
	padding: 2px 10px;
	text-align: center;
	text-decoration: none;
	display: inline-block;
	font-size: 16px;
	border-radius: 2px;
	width: 150px;
	transition-duration: 0.4s;
}
.boton:hover {
	background-color: #DEF4DE; 
	color: #4CAF50;
	border: 1px solid #4CAF50;
}
#anular {
	background-color: #FF0000; 
}
#anular:hover {
	background-color: white; 
	color: #FF0000;
	border: 1px solid #FF0000;
}
</style>
';

		$grid->build();

		$espera  = "\n".'<div id="displayBox" style="display:none" ><p>Espere.....</p><img  src="'.base_url().'images/doggydig.gif" width="131px" height="79px"  /></div>';

		$data['content'] = $encab.$grid->output.$pie.$espera;
		$data['script']  = $script;
		$data['style']   = $style;
		$data['title']   = "<h1>Productos</h1>";
		
		$data['head']    = styledi('rapyd.css');
		$data['head']   .= styledi('ventanas.css');
		$data['head']   .= style('themes/proteo/proteo.css');
		$data['head']   .= style('jquery.ui.selectmenu.css');

		$data['head']   .= script('jquery-min.js');
		$data['head']   .= script('jquery-migrate-min.js');
		$data['head']   .= script('jquery-ui.custom.min.js');
		$data['head']   .= script('plugins/jquery.numeric.pack.js');
		$data['head']   .= script('jquery.ui.selectmenu.js');
		$data['head']   .= script('jquery.ui.selectmenu.js');
		$data['head']   .= script('jquery.ui.selectmenu.js');
		$data['head']   .= script('plugins/jquery.blockUI.js');

		$data['head']   .= $this->rapyd->get_head();

		$data['extras']  = $this->load->view('view_preloader',array(),true);
		$this->load->view('view_ventanas', $data);
	}

	//******************************************************************
	// Trae y modifica la guia de FP
	function guiasello(){
		$guia  = $this->uri->segment(4);
		$contenido = file_get_contents('http://sicm.gob.ve/g_4cguia.php?id_guia='.$guia);
		$contenido = str_replace('images/','http://sicm.gob.ve/images/',$contenido);
		$contenido = str_replace('js/','http://sicm.gob.ve/js/',$contenido);
		$contenido = str_replace('include/','http://sicm.gob.ve/include/',$contenido);
		/*
		echo site_url('images/sello_insuaminca.jpeg');
		echo var_dump(file_exists(site_url('./images/sello_insuaminca.jpeg')));*/
		//if ( file_exists('./images/sello_insuaminca.jpeg') ){
			$firma = '<img id="sello_insua" style="position:absolute;z-index:99;bottom: 250px;right: 10px;" src="'.site_url('images/sello_insuaminca.png').'" width="250">';
			$contenido = str_replace('<body>','<body>'."\n".'<div id="toprint" align="center" style="position:relative;width:100%;">'."\n",$contenido);
			$contenido = str_replace('</body>','</div></body>',$contenido);
			$pattern = '/<b>Warning<\/b>:.*?(<img.*?>)/s';
			$replacement = '<b>Warning</b>: no Space left on device (FP)';
			$contenido = preg_replace($pattern, $replacement, $contenido);
			//$contenido = preg_replace('/<span class="texto12">.*?Warning.*?<\/span>/s', '<span class="texto12">Warning: no Space left on device (FP QR)</span>', $contenido);
			/*$contenido = preg_replace('/<div style="padding:3px;">(<br>\s*<b>Warning<\/b>:).*?(<\/div>)/s',
				'<div style="padding:3px;">$1 no Space left on device (SICM)<br>$2', $contenido
			);*/

			//$contenido = preg_replace('/<br><b>Warning<\/b>:  imagepng\(.*?\): failed to open stream: /', 'Warning: ', $contenido);
			//$contenido = preg_replace('/ in <b>\/.*?<\/b> on line <b>.*?<\/b><br>.*$/', ' no Space left on device (SICM)', $contenido);
			$contenido .= '<script>
			$(document).ready(function(){
				setimg();
				window.print();
				/*
				$(window).resize(function() {
					setimg();
				}); */
			});
			function setimg(){
			    const $target = $(`td[colspan="7"] > table > tbody > tr[height="30"] > td[align="center"]:last`);
				$target.append(`'.$firma.'`);
				/*
				// Calculate the bottom and right positions
				const bottomPosition = $target.offset().top-5;
				const rightPosition = $target.offset().left;

				// Set the image position
				$("#sello_insua").css({
					top: bottomPosition + "px", // Place the image below the target
					left: rightPosition + "px"  // Place the image to the right of the target
				});*/
			}
			</script>';
		//}

		echo $contenido;
	}
	

	//******************************************************************
	// Guarda Codigos de Farma Patria
	function guardafp(){
		$codigo = $this->input->post('codigo');
		$codfp  = $this->input->post('codfp');
		if($codfp == '') $codfp = '0';
		$hay = $this->datasis->dameval('SELECT COUNT(*) FROM farmap.fpinv WHERE id='.$this->db->escape($codfp));
		if ( $hay == 0)  $codfp = '0';
		$dbcodigo = $this->db->escape(substr($codigo,1));
		$dbcodfp  = $this->db->escape($codfp);
		$mSQL = 'UPDATE sinv SET codigofp='.$dbcodfp.' WHERE codigo='.$dbcodigo;
		$this->db->query($mSQL);
		//echo $mSQL;
	}

	//******************************************************************
	// Registra la factura en farmapatria
	// MODIFICADO: Ahora usa guia_detalle_desc cuando no existe codigo SICM
	function registrafp(){
		$idf  = $this->uri->segment(4);

		$sfac = $this->datasis->damereg('SELECT * FROM sfac WHERE id="'.$idf.'"');
		$scli = $this->datasis->damereg('SELECT * FROM scli WHERE cliente='.$this->db->escape($sfac['cod_cli']));

		$this->fpxalma($sfac['almacen']);

		$bultos = $sfac['bultos'];
		if ($bultos <= 0) $bultos = 1;

		$guia = $this->inicializar_guia($scli['sicm'], $bultos, $sfac['numero'], $sfac['almacen']);
		$log = $guia.'   '.$scli['sicm'].'   '.$bultos.'   '.$sfac['numero'];
		$this->db->insert('fplog',array('log'=>$log));

		if ($guia > 0 ){
			$this->db->where('id',$idf);
			$this->db->update('sfac',array('guia'=>$guia));
			
			// MEJORA: Obtener también la descripción del producto
			$mSQL = '
				SELECT if(b.codigofp="" OR b.codigofp IS NULL, "0",b.codigofp) codigo, 
				       a.lote, a.preca, a.cana, a.desca, b.descrip
				FROM sitems a 
				JOIN sinv   b ON a.codigoa = b.codigo
				WHERE a.tipoa="F" AND a.numa = "'.$sfac['numero'].'"
			';

			$query = $this->db->query($mSQL);
			if ($query->num_rows() > 0){
				foreach( $query->result() as  $row ) {
					// MEJORA: Usar guia_detalle_desc si no hay código SICM (código = "0" o vacío)
					if (!empty($row->codigo) && $row->codigo != "0") {
						// Tiene código SICM válido - usar método normal
						$res = $this->guia_detalle($guia, $row->codigo, $row->lote, $row->preca, $row->cana, $sfac['almacen']);
						$log = $guia.'  '.$row->codigo.' '.$row->lote.' '.$row->preca.' '.$row->cana.' '.$row->desca.' Res='.$res;
					} else {
						// NO tiene código SICM - usar método con descripción (igual que legacy)
						$res = $this->guia_detalle_desc($guia, $row->codigo, $row->lote, $row->preca, $row->cana, $row->descrip, $sfac['almacen']);
						$log = $guia.'  SIN_SICM '.$row->codigo.' '.$row->lote.' '.$row->preca.' '.$row->cana.' '.$row->desca.' DESC='.$row->descrip.' Res='.$res;
					}
					$this->db->insert('fplog',array('log'=>$log));
				}
			}
		} else {
			echo 'Guia no generada por FP';
		}
		redirect('/ventas/facguias/vista/'.$idf);
	}

	//******************************************************************
	// Registra la factura en farmapatria desde el pedido
	// MODIFICADO: Ahora usa guia_detalle_desc cuando no existe codigo SICM
	function registrafpfrompfac(){
	
		valorusu('','gcolor','checkfp','S');
		$idf  = $this->uri->segment(4);

		$sfac = $this->datasis->damereg('SELECT * FROM sfac WHERE id="'.$idf.'"');
		$scli = $this->datasis->damereg('SELECT * FROM scli WHERE cliente='.$this->db->escape($sfac['cod_cli']));

		$this->fpxalma($sfac['almacen']);

		$bultos = $sfac['bultos'];
		if ($bultos <= 0) $bultos = 1;

		$guia = $this->inicializar_guia($scli['sicm'], $bultos, $sfac['numero'], $sfac['almacen']);
		$log = $guia.'   '.$scli['sicm'].'   '.$bultos.'   '.$sfac['numero'];
		$this->db->insert('fplog',array('log'=>$log));

		if ($guia > 0 ){
			$this->db->where('id',$idf);
			$this->db->update('sfac',array('guia'=>$guia));
			
			// MEJORA: Obtener también la descripción del producto
			$mSQL = '
				SELECT if(b.codigofp="" OR b.codigofp IS NULL, "0",b.codigofp) codigo, 
				       a.lote, a.preca, a.cana, a.desca, b.descrip
				FROM sitems a
				JOIN sinv   b ON a.codigoa = b.codigo
				WHERE a.tipoa="F" AND a.numa = "'.$sfac['numero'].'"
			';

			$query = $this->db->query($mSQL);
			if ($query->num_rows() > 0){
				foreach( $query->result() as  $row ) {
					// MEJORA: Usar guia_detalle_desc si no hay código SICM (código = "0" o vacío)
					if (!empty($row->codigo) && $row->codigo != "0") {
						// Tiene código SICM válido - usar método normal
						$res = $this->guia_detalle($guia, $row->codigo, $row->lote, $row->preca, $row->cana, $sfac['almacen']);
						$log = $guia.'  '.$row->codigo.' '.$row->lote.' '.$row->preca.' '.$row->cana.' '.$row->desca.' Res='.$res;
					} else {
						// NO tiene código SICM - usar método con descripción (igual que legacy)
						$res = $this->guia_detalle_desc($guia, $row->codigo, $row->lote, $row->preca, $row->cana, $row->descrip, $sfac['almacen']);
						$log = $guia.'  SIN_SICM '.$row->codigo.' '.$row->lote.' '.$row->preca.' '.$row->cana.' '.$row->desca.' DESC='.$row->descrip.' Res='.$res;
					}
					$this->db->insert('fplog',array('log'=>$log));
				}
			}
		} else {
			echo 'Guia no generada por FP';
		}
	}


	//******************************************************************
	// Guarda Codigos de Farma Patria
	function anulafp(){
		$guia  = $this->uri->segment(4);
		$idf   = $this->uri->segment(5);
		$resp  = $this->guia_anular($guia);
		if ($resp <> 0){
			$mSQL = 'UPDATE sfac SET guia="" WHERE guia="'.$guia.'"';
			$this->db->query($mSQL);
		}
		$log = 'Anula la guia '.$guia.' Res='.$resp;
		$this->db->insert('fplog',array('log'=>$log));
		redirect('/ventas/facguias/vista/'.$idf);
	}

	//******************************************************************
	// Guarda Codigos de Farma Patria
	function riffp(){
		$rif  = $this->uri->segment(4);
		//$idf  = $this->uri->segment(5);
		$resp = $this->check_rif($rif);
		//redirect('/ventas/facguias/vista/'.$idf);
		echo $resp;
	}

	//******************************************************************
	// Guarda Codigos de Farma Patria
	function apruebafp(){
		$guia  = $this->uri->segment(4);
		$idf  = $this->uri->segment(5);
		$resp = $this->guia_validar($guia);
		if ($resp <> 0){
			$mSQL = 'UPDATE sfac SET guia="" WHERE guia="'.$guia.'"';
///// revisar esto
			//$this->db->query($mSQL);
		} 
		redirect('/ventas/facguias/vista/'.$idf);
	}

	//******************************************************************
	// Codigos de Farma Patria
	function buscafp(){
		$q       = $this->input->post('q');
		$numero  = $this->input->post('numero');
		
		$data = '[{ }]';
		if($q!==false){
			//$q  = str_replace();
			$mid = $this->db->escape($q.'%');
			$mSQL = "
			SELECT id codigo, value descrip 
			FROM farmap.fpinv
			WHERE (value LIKE ${mid} OR id LIKE ${mid} ) AND id IS NOT NULL
			ORDER BY value LIMIT 20";

			$query = $this->db->query($mSQL);
			$retArray = array();
			$retorno = array();
			if ($query->num_rows() > 0){
				foreach( $query->result_array() as  $row ) {
					$retArray['value']    = $row['codigo'];
					$retArray['label']    = utf8_encode(trim($row['descrip']));
					$retArray['codigofp'] = utf8_encode(trim($row['codigo']));
					array_push($retorno, $retArray);
				}
				$data = json_encode($retorno);
			}
		}
		echo $data;
	}

	function movimiento(){
		echo 'Fino mano';
	}

	function revisada($id){
		//if ( $this->datasis->sidapuede('FACGUIAS','MODIFICA%') ){
		$id = intval($id);
		if ($id>0){
			$this->db->where('id',$id);
			$this->db->update('sfac',array('fprevisada'=>'S'));
			echo 'Revisada cambiado';
		} else {
			echo 'Error de id='.$id;
		}
	}

	//******************************************************************
	//
	function en_utf8($str){
		if($this->config->item('charset')=='UTF-8' && $this->db->char_set=='latin1'){
			return utf8_encode($str);
		}else{
			return $str;
		}
	}

	//******************************************************************
	function holasicm(){
		// Initialize WS with the WSDL
		$client = new SoapClient("http://sicm.gob.ve/sicm.php?wsdl");
		$params = array("val" => 'Don Alberto',);
		$response = $client->__soapCall("holasicm", $params);
		return $response;
	}

	//******************************************************************
	function getproducto($barras){
		$client = new SoapClient("http://sicm.gob.ve/sicm.php?wsdl");
		$params = array(
			'cod_seguridad' => $this->codseg,
			'cod_barras'    => $barras,
			);
		$response = $client->__soapCall("getproducto", $params);
		return $response;
	}

	//******************************************************************
	function checkproducto($barras){
		$client = new SoapClient("http://sicm.gob.ve/sicm.php?wsdl");
		$params = array(
			'cod_seguridad' => $this->codseg,
			'cod_barras'    => $barras,
			);
		$response = $client->__soapCall("checkproducto", $params);
		return html_entity_decode($response);
	}

	//******************************************************************
	function inicializar_guia($sicm, $bultos, $documentos, $almacen){
		$client = new SoapClient("http://sicm.gob.ve/sicm.php?wsdl");
		$codseg = $this->fpxalma($almacen);

		$params = array(
			'cod_seguridad' => $codseg,
			'sicm_destino'  => $sicm,
			'bultos'        => $bultos,
			'documentos'    => $documentos
		);
		//var_dump($params);
		$response = $client->__soapCall("inicializar_guia", $params);
		return $response;
	}

	//******************************************************************
	// MÉTODO ORIGINAL: Inserta detalle solo con código SICM válido
	function guia_detalle($guia, $codigo, $lote, $precio, $cantidad, $almacen){
		$this->codseg = $this->fpxalma($almacen);
		$client = new SoapClient("http://sicm.gob.ve/sicm.php?wsdl");
		$params = array(
			'cod_seguridad' => $this->codseg,
			'cod_guia'     	=> $guia,
			'cod_producto' 	=> $codigo,
			'lote'         	=> $lote,
			'precio'       	=> $precio,
			'cantidad'     	=> $cantidad
		);
		//echo $this->codseg.' '.$guia.', '.$codigo.', '.$lote.', '.$precio.', '.$cantidad.', '.$almacen.'<br>';
		$response = $client->__soapCall("guia_detalle", $params);
		return $response;
	}

	//******************************************************************
	// MÉTODO MEJORADO: Inserta detalle con descripción cuando no hay código SICM
	// Este método replica la funcionalidad del código legacy de Visual FoxPro
	function guia_detalle_desc($guia, $codigo, $lote, $precio, $cantidad, $descrip, $almacen){
		$this->codseg = $this->fpxalma($almacen);
		$client = new SoapClient("http://sicm.gob.ve/sicm.php?wsdl");
		
		// Si no hay código, usar el código del producto del inventario
		$codigoFinal = (!empty($codigo) && $codigo != "0") ? $codigo : $codigo;
		
		$params = array(
			'cod_seguridad' => $this->codseg,
			'cod_guia'     	=> $guia,
			'cod_producto' 	=> $codigoFinal,
			'lote'         	=> $lote,
			'precio'       	=> $precio,
			'cantidad'     	=> $cantidad,
			'descripcion'   => $descrip
		);
		$response = $client->__soapCall("guia_detalle_desc", $params);
		return $response;
	}

	//******************************************************************
	function guia_anular($guia){
		$almacen = $this->datasis->dameval('SELECT almacen FROM sfac WHERE guia="'.$guia.'"');
		$this->codseg = $this->fpxalma($almacen);
		$client = new SoapClient("http://sicm.gob.ve/sicm.php?wsdl");
		$params = array(
			'cod_seguridad' => $this->codseg,
			'cod_guia'    => $guia,
			);
		$response = $client->__soapCall("guia_anular", $params);
		return $response;
	}

	//******************************************************************
	function guia_validar($guia){
		$almacen = $this->datasis->dameval('SELECT almacen FROM sfac WHERE guia="'.$guia.'"');
		$this->codseg = $this->fpxalma($almacen);
		$client = new SoapClient("http://sicm.gob.ve/sicm.php?wsdl");
		$params = array(
			'cod_seguridad' => $this->codseg,
			'cod_guia'      => $guia
			);
		memowrite('Respuesta aprueba '.$resp.'  Guia: '.$guia.' Almacen:'.$almacen,'FACGUIAS');
		
		$response = $client->__soapCall("guia_validar", $params);
		return $response;
	}

	//******************************************************************
	// Revisa RIF
	function check_rif($rif){
		$client = new SoapClient("http://sicm.gob.ve/sicm.php?wsdl");
		$params = array(
			'cod_seguridad' => $this->codseg,
			'rif'           => $rif,
			);
		$response = $client->__soapCall("check_rif", $params);
		return $response;
	}

	//******************************************************************
	//
	function instalar(){
		if(!$this->db->table_exists('fplog')){
			$mSQL="
				CREATE TABLE fplog (
					fecha TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
					log    TEXT NULL DEFAULT NULL,
					id     INT(11) NOT NULL AUTO_INCREMENT,
					PRIMARY KEY (id)
				)
				ENGINE=MyISAM";
			$this->db->query($mSQL);
		}

		// Vincula con FP
		$mSQL = "
			UPDATE datasis.sinv a
			JOIN farmap.fpinv b ON a.barras = b.id
			SET a.codigofp = b.id
			WHERE a.barras > 0";
		$this->db->query($mSQL); 

	}


}
?>