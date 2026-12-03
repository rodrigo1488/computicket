from flask import Blueprint, render_template, request, jsonify, send_file, current_app
from flask_login import login_required, current_user
from .. import db
from ..models import ServiceOrder, User
from ..services.unico_finance import (
	UnicoFinanceBlocked,
	check_finance_ps_deletable,
	delete_finance_ps,
)
from .utils import connect_postgres
from .printer import (
	generateDeliveryReceipt,
	generateCombinedPSAndDeliveryReceipt,
	generateCombinedBillingOrderAndDeliveryReceipt,
	generateBillingOrderPDF,
	generateOpenServiceOrderPDF,
	insert_ps_with_transaction_control,
	PS_DOCUMENT_CONFLICT,
)
from ..services.faturamento_products import (
	search_products as search_products_pg,
	validate_products,
	create_dav,
	products_summary,
)
from datetime import datetime, date
import json
import os
from pathlib import Path

bp = Blueprint("service_orders", __name__)

FINALIZED_UNICO_STATUSES = {3, 5}
OS_STATUS_ABERTA = 2
OS_FILIAL_ID = 1
OS_PRIORIDADE_ID = 9
OS_ATENDENTE_PADRAO = 1489
OS_CNPJ_FILIAL = "10.579.611/0001-90"
OS_TITULO_DAV = "ORDEM SERVICO"

_OS_SEARCH_SELECT = """
			os.codigo,
			os.idcliente,
			os.data,
			os.descricaoitem,
			os.problemadescrito,
			os.servicoexecutado,
			os.status,
			os.valor,
			os.observacao,
			os.fimservico,
			COALESCE(os.nomeresponsavelretirada, '') AS tecnico_unico,
			COALESCE(ent.nome, '') AS nome_cliente
"""


def _fmt_os_dt(value) -> str:
	if not value:
		return ""
	if isinstance(value, datetime):
		return value.strftime("%d/%m/%Y %H:%M")
	if isinstance(value, date):
		return value.strftime("%d/%m/%Y")
	return str(value)


def _as_naive_dt(value):
	if value is None:
		return None
	if isinstance(value, datetime):
		return value.replace(tzinfo=None) if value.tzinfo else value
	if isinstance(value, date):
		return datetime.combine(value, datetime.min.time())
	return None


def _local_os_by_codigo(codigo) -> ServiceOrder | None:
	if codigo is None or str(codigo).strip() == "":
		return None
	return ServiceOrder.query.filter_by(codigo=str(codigo).strip()).first()


def _resolve_technician(name: str | None):
	cleaned = (name or "").strip()
	if cleaned:
		match = User.query.filter(db.func.lower(User.name) == cleaned.lower()).first()
		if match:
			return match.id, match.name
		return None, cleaned
	uid = current_user.id if hasattr(current_user, "id") else None
	uname = getattr(current_user, "name", None) or "Técnico"
	return uid, uname


def _lookup_ps_document(cursor, codigo) -> str | None:
	doc = f"PS/OS-{codigo}"
	try:
		cursor.execute(
			"SELECT documento FROM financeiro WHERE documento = %s LIMIT 1",
			(doc,),
		)
		row = cursor.fetchone()
		if row and row[0]:
			return str(row[0])
		cursor.execute(
			"SELECT documento FROM financeiro WHERE documento ILIKE %s ORDER BY id DESC LIMIT 1",
			(f"%OS-{codigo}%",),
		)
		row = cursor.fetchone()
		if row and row[0]:
			return str(row[0])
	except Exception as e:
		print(f"Erro ao buscar PS da OS {codigo}: {e}")
	return None


def _client_payload_from_row(client_row) -> dict:
	if not client_row:
		return {}
	return {
		"id": client_row[0],
		"nome": client_row[1],
		"cnpjcpf": client_row[2],
		"celular": client_row[3],
		"email": client_row[4],
		"endereco": client_row[5],
		"numeroendereco": client_row[6],
		"extra9": client_row[7],
		"extra10": client_row[8],
	}


def _fetch_client_row(cursor, client_id):
	if not client_id:
		return None
	try:
		cursor.execute(
			"SELECT id, nome, cnpjcpf, celular, email, endereco, numeroendereco, extra9, extra10 FROM entidade WHERE id = %s",
			(client_id,),
		)
		return cursor.fetchone()
	except Exception as e:
		print(f"Erro ao buscar cliente: {e}")
		return None

@bp.route("/")
@login_required
def list_service_orders():
	"""Página principal de ordens de serviço"""
	return render_template("service_orders/list.html")

@bp.route("/finalizadas")
@login_required
def list_finalized():
	"""Lista ordens de serviço finalizadas"""
	# Parâmetros de paginação
	page = request.args.get('page', 1, type=int)
	per_page = request.args.get('per_page', 20, type=int)

	# Parâmetros de filtro
	status = request.args.get('status', '', type=str).strip()
	technician_name = request.args.get('technician_name', '', type=str).strip()
	q = request.args.get('q', '', type=str).strip()
	date_from = request.args.get('date_from', '', type=str).strip()
	date_to = request.args.get('date_to', '', type=str).strip()

	query = ServiceOrder.query
	if status:
		query = query.filter(ServiceOrder.status == int(status))
	if technician_name:
		query = query.filter(ServiceOrder.technician_name == technician_name)
	if q:
		like = f"%{q}%"
		query = query.filter(db.or_(ServiceOrder.client_name.ilike(like), ServiceOrder.codigo.ilike(like)))
	if date_from:
		try:
			dt_from = datetime.strptime(date_from, "%Y-%m-%d")
			query = query.filter(ServiceOrder.completion_date >= dt_from)
		except ValueError:
			pass
	if date_to:
		try:
			dt_to = datetime.strptime(date_to, "%Y-%m-%d")
			dt_to = dt_to.replace(hour=23, minute=59, second=59)
			query = query.filter(ServiceOrder.completion_date <= dt_to)
		except ValueError:
			pass

	# Buscar ordens de serviço do SQLite com paginação
	pagination = query.order_by(ServiceOrder.completion_date.desc()).paginate(
		page=page, 
		per_page=per_page, 
		error_out=False
	)
	
	service_orders = pagination.items

	technicians = [
		row[0] for row in
		db.session.query(ServiceOrder.technician_name).distinct().order_by(ServiceOrder.technician_name.asc()).all()
		if row[0]
	]

	return render_template("service_orders/finalized.html", 
						   service_orders=service_orders, 
						   pagination=pagination,
						   technicians=technicians,
						   current_filters={
							   'status': status,
							   'technician_name': technician_name,
							   'q': q,
							   'date_from': date_from,
							   'date_to': date_to,
						   })

@bp.route("/finalizar")
@login_required
def finalize_service_order():
	"""Tela para finalizar ordem de serviço"""
	return render_template("service_orders/finalize.html")

@bp.route("/search/<codigo>")
@login_required
def search_service_order(codigo):
	"""Compatibilidade: busca OS e retorna a primeira ocorrência"""
	try:
		term = (codigo or "").strip()
		results = _search_service_orders(term, limit=1)
		if not results:
			if _local_os_by_codigo(term):
				return jsonify({"error": "Esta OS já está no Computicket", "already_in_computicket": True}), 409
			return jsonify({"error": "Ordem de serviço não encontrada"}), 404
		return jsonify(results[0])
	except Exception as e:
		return jsonify({"error": f"Erro ao buscar ordem de serviço: {str(e)}"}), 500


def _search_service_orders(term: str, limit: int = 30):
	"""Busca ordens em aberto por código exato e nome do cliente (ILIKE).

	OS já finalizadas no Unico (status 3/5) só entram se ainda não existirem
	no Computicket — recuperação pontual, sem reenviar ao ERP.
	"""
	conn = connect_postgres()
	if not conn:
		raise Exception("Erro ao conectar com banco PostgreSQL")

	cursor = conn.cursor()
	try:
		query_term = (term or "").strip()
		like_term = f"%{query_term}%"

		cursor.execute(f"""
			SELECT
				{_OS_SEARCH_SELECT}
			FROM ordemservico os
			LEFT JOIN entidade ent ON ent.id = os.idcliente
			WHERE os.status != 5
			  AND (
					CAST(os.codigo AS TEXT) = %s
					OR COALESCE(ent.nome, '') ILIKE %s
			  )
			ORDER BY
				CASE WHEN CAST(os.codigo AS TEXT) = %s THEN 0 ELSE 1 END,
				os.data DESC
			LIMIT %s
		""", (query_term, like_term, query_term, limit))
		rows = list(cursor.fetchall() or [])

		# Código exato finalizado no Unico (status 5 fica fora do filtro acima)
		if query_term and not any(str(r[0]) == query_term for r in rows):
			cursor.execute(f"""
				SELECT
					{_OS_SEARCH_SELECT}
				FROM ordemservico os
				LEFT JOIN entidade ent ON ent.id = os.idcliente
				WHERE CAST(os.codigo AS TEXT) = %s
				LIMIT 1
			""", (query_term,))
			exact = cursor.fetchone()
			if exact:
				rows.append(exact)

		codigos = [str(r[0]) for r in rows]
		existing = set()
		if codigos:
			existing = {
				str(c)
				for (c,) in db.session.query(ServiceOrder.codigo)
				.filter(ServiceOrder.codigo.in_(codigos))
				.all()
			}

		results = []
		for row in rows:
			os_codigo = str(row[0])
			if os_codigo in existing:
				continue
			client_id = row[1]
			os_data = row[2]
			equipamento = row[3]
			problema_descrito = row[4]
			servico_executado = row[5]
			status = row[6]
			valor = row[7]
			observacao = row[8]
			fimservico = row[9]
			tecnico_unico = (row[10] or "").strip()
			try:
				status_int = int(status) if status is not None else 0
			except (TypeError, ValueError):
				status_int = 0
			orphan = status_int in FINALIZED_UNICO_STATUSES

			client_data = _client_payload_from_row(_fetch_client_row(cursor, client_id))
			no_charge = bool(client_data.get("extra10")) if client_data.get("extra10") is not None else False
			if orphan and status_int == 3:
				no_charge = True
			tech_name = tecnico_unico or getattr(current_user, "name", None) or ""
			ps_number = _lookup_ps_document(cursor, os_codigo) if orphan else None

			results.append({
				"codigo": os_codigo,
				"id_cliente": client_id,
				"data_abertura": _fmt_os_dt(os_data),
				"data_conclusao": _fmt_os_dt(fimservico) if orphan else "",
				"equipamento": equipamento or "Equipamento não informado",
				"problema_descrito": problema_descrito or "Problema não descrito",
				"servico_executado": servico_executado or "",
				"tecnico": tech_name,
				"status": status_int,
				"valor": float(valor) if valor else 0.0,
				"observacoes": observacao or "",
				"cliente": client_data,
				"no_charge": no_charge,
				"orphan": orphan,
				"ps_number": ps_number,
			})

		return results
	finally:
		cursor.close()
		conn.close()


@bp.route("/search")
@login_required
def search_service_orders():
	"""Busca ordens por nome do cliente (ILIKE) ou código exato."""
	try:
		term = (request.args.get("q") or "").strip()
		if not term:
			return jsonify({"results": []})
		results = _search_service_orders(term, limit=30)
		already = bool(term) and not results and _local_os_by_codigo(term) is not None
		return jsonify({"results": results, "already_in_computicket": already})
	except Exception as e:
		return jsonify({"error": f"Erro ao buscar ordem de serviço: {str(e)}"}), 500


def _txt(value) -> str:
	if value is None:
		return ""
	return str(value).strip()


def _insert_open_ordemservico(cursor, payload: dict) -> dict:
	"""INSERT legado em ordemservico no Postgres Unico (mesmo payload do agente)."""
	client_id = int(payload["client_id"])
	descricaoitem = _txt(payload.get("descricaoitem"))
	problemadescrito = _txt(payload.get("problemadescrito"))
	senha = _txt(payload.get("senha"))
	solicitante = _txt(payload.get("solicitante"))
	serial = _txt(payload.get("numerofabricacao"))
	caracteristicas = _txt(payload.get("caracteristicas"))
	observacao = _txt(payload.get("observacao"))
	now = datetime.now()
	millis = int(now.timestamp() * 1000)

	cursor.execute(
		"SELECT id, nome, cnpjcpf FROM entidade WHERE id = %s",
		(client_id,),
	)
	client = cursor.fetchone()
	if not client:
		raise ValueError("Cliente não encontrado no Uniplus")
	nomecliente = _txt(client[1])
	cnpjcpfcliente = _txt(client[2])

	idusuario = payload.get("external_user_id")
	idatendente = payload.get("external_rep_id") or OS_ATENDENTE_PADRAO
	try:
		idusuario = int(idusuario) if idusuario is not None else None
	except (TypeError, ValueError):
		idusuario = None
	try:
		idatendente = int(idatendente) if idatendente else OS_ATENDENTE_PADRAO
	except (TypeError, ValueError):
		idatendente = OS_ATENDENTE_PADRAO

	cursor.execute(
		"SELECT COALESCE(MAX(id), 0) + 1, COALESCE(MAX(codigo), 0) + 1 FROM ordemservico"
	)
	new_id, new_codigo = cursor.fetchone()
	new_id = int(new_id)
	new_codigo = int(new_codigo)
	evento = f"Ordem de serviço {new_codigo} iniciada"

	cursor.execute(
		"""
		INSERT INTO ordemservico (
			id, idcliente, data, descricaoitem, problemadescrito,
			servicoexecutado, serviconaoexecutado, idatendente, caracteristicas,
			entradaitem, status, valor, codigo, inicioservico, idfilial, garantia,
			numeronotafiscal, deslocamento,
			extra1, extra2, extra3, extra4, extra5, extra6, extra7, extra8, extra9, extra10,
			idprioridade, ecfserie, ecfmfadicional, ecftipo, ecfmarca, ecfmodelo,
			coo, numerofabricacao, dataos, ccf, hash, existeevento, idultimotecnico,
			currenttimemillis, valorprodutos, valorservicos, valorbrinde,
			descontosubtotal, percentualdescontosubtotal,
			extra11, extra12, extra13, extra14, extra15, extra16,
			cooger, pdv, geroufinanceiro, observacao, laudotecnico, titulodav,
			cnpjcpfcliente, nomecliente, cnpjfilial, marca, modelo, anofabricacao,
			placa, renavam, faturouparacupom, faturouparanota, orcamento, orcamentoaprovado,
			idusuarioaprovacaoorcamento, descsubtotalproduto, percdescsubtotalproduto,
			descsubtotalservico, percdescsubtotalservico, observacaogarantia, impresso,
			nomeresponsavelretirada, descricaotipoultimoevento, dataultimoevento,
			descricaoultimoevento, hashpafnfce, idusuario
		) VALUES (
			%s, %s, %s, %s, %s,
			%s, %s, %s, %s,
			%s, %s, %s, %s, %s, %s, %s,
			%s, %s,
			%s, %s, %s, %s, %s, %s, %s, %s, %s, %s,
			%s, %s, %s, %s, %s, %s,
			%s, %s, %s, %s, %s, %s, %s,
			%s, %s, %s, %s,
			%s, %s,
			%s, %s, %s, %s, %s, %s,
			%s, %s, %s, %s, %s, %s,
			%s, %s, %s, %s, %s, %s,
			%s, %s, %s, %s, %s, %s,
			%s, %s, %s,
			%s, %s, %s, %s,
			%s, %s, %s,
			%s, %s, %s
		)
		RETURNING id, codigo
		""",
		(
			new_id, client_id, now, descricaoitem, problemadescrito,
			"", "", idatendente, caracteristicas,
			now, OS_STATUS_ABERTA, 0.0, new_codigo, now, OS_FILIAL_ID, 0,
			"", "",
			serial, "", "", senha, "- ", solicitante, "", "", "", "",
			OS_PRIORIDADE_ID, "", "", "", "", "",
			0, serial, now.date(), 0, 0, 1, idatendente,
			millis, 0.0, 0.0, 0.0,
			0.0, 0.0,
			"", "", "", "", "", "",
			0, 0, 0, observacao, "", OS_TITULO_DAV,
			cnpjcpfcliente, nomecliente, OS_CNPJ_FILIAL, "", "", 0,
			"", "", 0, 0, 0, -1,
			idusuario, 0.0, 0.0,
			0.0, 0.0, "", 0,
			"", "Inicialização", now,
			evento, 0, idusuario,
		),
	)
	row = cursor.fetchone()
	oid = int(row[0]) if row else new_id
	ocode = int(row[1]) if row else new_codigo
	return {
		"ok": True,
		"id": oid,
		"codigo": ocode,
		"status": OS_STATUS_ABERTA,
		"idcliente": client_id,
		"nomecliente": nomecliente,
	}


@bp.route("/abrir", methods=["POST"])
@login_required
def open_service_order():
	"""Abre uma ordem de serviço diretamente no Uniplus."""
	data = request.get_json(silent=True) or {}
	try:
		client_id = int(data.get("client_id") or 0)
	except (TypeError, ValueError):
		client_id = 0
	descricaoitem = _txt(data.get("descricaoitem") or data.get("equipamento"))
	problemadescrito = _txt(data.get("problemadescrito") or data.get("problema"))
	senha = _txt(data.get("senha") or data.get("extra4"))
	if not client_id:
		return jsonify({"error": "Cliente é obrigatório"}), 400
	if not descricaoitem:
		return jsonify({"error": "Equipamento é obrigatório"}), 400
	if not problemadescrito:
		return jsonify({"error": "Problema descrito é obrigatório"}), 400
	if not senha:
		return jsonify({"error": "Senha é obrigatória"}), 400

	payload = {
		"client_id": client_id,
		"descricaoitem": descricaoitem,
		"problemadescrito": problemadescrito,
		"senha": senha,
		"solicitante": _txt(data.get("solicitante") or data.get("extra6")),
		"numerofabricacao": _txt(data.get("numerofabricacao") or data.get("serial")),
		"caracteristicas": _txt(data.get("caracteristicas")),
		"observacao": _txt(data.get("observacao")),
		"technician_name": getattr(current_user, "name", None) or "",
	}

	from ..uniplus_jobs import UniplusJobError, agent_enabled, enqueue_and_wait
	from ..services.faturamento_products import get_external_user_data

	conn = connect_postgres()
	cursor = None
	try:
		if conn:
			cursor = conn.cursor()
			try:
				ext_uid, ext_rid = get_external_user_data(cursor, current_user)
				payload["external_user_id"] = ext_uid
				payload["external_rep_id"] = ext_rid
			except Exception:
				pass

		if agent_enabled():
			result = enqueue_and_wait("open_ordemservico", payload, timeout=90.0)
		else:
			if not conn or not cursor:
				return jsonify({"error": "Erro ao conectar com banco PostgreSQL"}), 500
			try:
				conn.rollback()
				original_autocommit = conn.autocommit
				conn.autocommit = False
				result = _insert_open_ordemservico(cursor, payload)
				conn.commit()
			except Exception:
				conn.rollback()
				raise
			finally:
				if conn and not conn.closed:
					conn.autocommit = original_autocommit
	except UniplusJobError as e:
		return jsonify({"error": str(e)}), 502
	except ValueError as e:
		return jsonify({"error": str(e)}), 400
	except Exception as e:
		return jsonify({"error": f"Erro ao abrir ordem de serviço: {e}"}), 500
	finally:
		if cursor:
			try:
				cursor.close()
			except Exception:
				pass
		if conn:
			try:
				conn.close()
			except Exception:
				pass

	codigo = result.get("codigo")
	nome = result.get("nomecliente") or "cliente"
	return jsonify({
		"message": f"Ordem de serviço {codigo} aberta no Uniplus para {nome}",
		"codigo": codigo,
		"id": result.get("id"),
		"status": result.get("status", OS_STATUS_ABERTA),
		"idcliente": result.get("idcliente", client_id),
		"nomecliente": result.get("nomecliente"),
		"technician_name": getattr(current_user, "name", None) or "",
		"descricaoitem": descricaoitem,
		"problemadescrito": problemadescrito,
		"senha": senha,
		"solicitante": payload.get("solicitante") or "",
		"numerofabricacao": payload.get("numerofabricacao") or "",
		"caracteristicas": payload.get("caracteristicas") or "",
		"observacao": payload.get("observacao") or "",
	})


@bp.route("/imprimir-abertura", methods=["POST"])
@login_required
def print_open_service_order():
	"""Gera o comprovante de abertura da OS em A4 ou térmica 80mm."""
	data = request.get_json(silent=True) or {}
	codigo = _txt(data.get("codigo"))
	if not codigo:
		return jsonify({"error": "Código da OS é obrigatório"}), 400
	formato = _txt(data.get("formato") or data.get("format") or "a4").lower()
	success, result = generateOpenServiceOrderPDF(
		os_number=codigo,
		client_name=_txt(data.get("client_name") or data.get("nomecliente")) or "Cliente",
		equipment=_txt(data.get("descricaoitem") or data.get("equipamento")),
		problem=_txt(data.get("problemadescrito") or data.get("problema")),
		responsible_name=_txt(data.get("technician_name")) or (getattr(current_user, "name", None) or "Técnico"),
		opened_at=_txt(data.get("opened_at")) or datetime.now().strftime("%d/%m/%Y %H:%M"),
		senha=_txt(data.get("senha") or data.get("extra4")),
		solicitante=_txt(data.get("solicitante")),
		serial=_txt(data.get("numerofabricacao") or data.get("serial")),
		caracteristicas=_txt(data.get("caracteristicas")),
		observacao=_txt(data.get("observacao")),
		formato=formato,
	)
	if not success:
		return jsonify({"error": f"Erro ao gerar impressão: {result}"}), 500
	kind = "termica" if formato in {"termica", "térmica", "thermal", "80mm"} else "a4"
	return jsonify({
		"message": f"Comprovante da OS {codigo} gerado ({'térmica 80mm' if kind == 'termica' else 'A4'})",
		"pdf_file": result,
		"formato": kind,
	})


@bp.route("/produtos")
@login_required
def search_products():
	"""Busca produtos ativos do sistema de faturamento (PostgreSQL) para vincular à OS"""
	try:
		q = request.args.get("q", "").strip()
		products = search_products_pg(q)
		return jsonify({"products": products})
	except ConnectionError as e:
		return jsonify({"error": str(e)}), 500
	except Exception as e:
		return jsonify({"error": f"Erro ao buscar produtos: {str(e)}"}), 500


def _persist_orphan_os(
	*,
	cursor,
	conn,
	codigo: str,
	client_id,
	os_data,
	equipamento,
	problema_descrito,
	servico_executado: str,
	observacao,
	status: int,
	valor: float,
	fimservico,
	tecnico_unico: str | None,
	client_data: dict,
):
	"""Grava no Computicket uma OS já finalizada no Unico, sem alterar o ERP."""
	ps_number = _lookup_ps_document(cursor, codigo)
	try:
		cursor.close()
	except Exception:
		pass
	try:
		conn.close()
	except Exception:
		pass

	existing = _local_os_by_codigo(codigo)
	if existing:
		return jsonify({
			"error": "Esta OS já está no Computicket",
			"already_in_computicket": True,
		}), 409

	no_charge = bool(client_data.get("extra10")) if client_data.get("extra10") is not None else False
	if status == 3:
		no_charge = True
	has_contract = bool(client_data.get("extra9")) if client_data.get("extra9") else False
	client_name = (client_data.get("nome") or "").strip() or "Cliente não informado"
	tech_id, tech_name = _resolve_technician(tecnico_unico)
	completion = _as_naive_dt(fimservico) or datetime.now()
	executed = (servico_executado or "").strip() or "Serviço executado (Uniplus)"

	try:
		service_order = ServiceOrder(
			codigo=codigo,
			client_id=client_id,
			client_name=client_name,
			client_document=client_data.get("cnpjcpf"),
			client_phone=client_data.get("celular"),
			client_address=client_data.get("endereco"),
			client_address_number=client_data.get("numeroendereco"),
			equipment=equipamento or "Equipamento não informado",
			problem_description=problema_descrito or "Problema não descrito",
			service_executed=executed,
			observations=observacao or "",
			value=float(valor or 0),
			ps_number=ps_number,
			ps_generated=bool(ps_number),
			delivery_receipt_generated=False,
			status=status,
			no_charge=no_charge,
			has_contract=has_contract,
			opening_date=_as_naive_dt(os_data),
			completion_date=completion,
			technician_id=tech_id,
			technician_name=tech_name,
		)
		db.session.add(service_order)
		db.session.commit()
	except Exception as e:
		db.session.rollback()
		print(f"Erro ao gravar OS órfã {codigo}: {e}")
		return jsonify({"error": f"Falha ao gravar OS no Computicket: {e}"}), 500

	return jsonify({
		"message": "OS gravada no Computicket (já estava finalizada no Uniplus)",
		"orphan_synced": True,
		"ps_generated": bool(ps_number),
		"ps_file": None,
		"ps_number": ps_number,
		"delivery_generated": False,
		"delivery_file": None,
		"has_contract": has_contract,
		"no_charge": no_charge,
		"final_status": status,
		"dav_id": None,
		"dav_codigo": None,
		"ps_warning": None,
	})


@bp.route("/processar-finalizacao", methods=["POST"])
@login_required
def process_finalization():
	"""Processa a finalização da ordem de serviço"""
	try:
		data = request.get_json()
		# Normaliza para string: listagem SQLite usa codigo UNIQUE VARCHAR
		codigo = str(data.get("codigo") or "").strip()
		servico_executado = data.get("servico_executado")
		valor = float(data.get("valor", 0))
		produtos = data.get("produtos", [])  # [{id, quantidade}]
		
		if not codigo or not servico_executado:
			return jsonify({"error": "Código e serviço executado são obrigatórios"}), 400
		
		# Buscar ordem de serviço
		conn = connect_postgres()
		if not conn:
			return jsonify({"error": "Erro ao conectar com banco PostgreSQL"}), 500
		
		cursor = conn.cursor()
		# Buscar campos específicos baseado na estrutura do JSON
		cursor.execute("""
			SELECT codigo, idcliente, data, descricaoitem, problemadescrito, 
				   servicoexecutado, status, valor, observacao,
				   fimservico, nomeresponsavelretirada
			FROM ordemservico 
			WHERE CAST(codigo AS TEXT) = %s
		""", (codigo,))
		row = cursor.fetchone()
		
		if not row:
			cursor.close()
			conn.close()
			return jsonify({"error": "Ordem de serviço não encontrada"}), 404
		
		# Extrair dados da row
		os_codigo = str(row[0])
		client_id = row[1]
		os_data = row[2]
		equipamento = row[3]
		problema_descrito = row[4]
		servico_executado_atual = row[5]
		status = row[6]
		valor_atual = row[7]
		observacao = row[8]
		fimservico = row[9] if len(row) > 9 else None
		tecnico_unico = (row[10] or "").strip() if len(row) > 10 else ""
		codigo = os_codigo
		
		# Buscar dados do cliente
		client_data = _client_payload_from_row(_fetch_client_row(cursor, client_id))

		try:
			unico_status = int(status) if status is not None else 0
		except (TypeError, ValueError):
			unico_status = 0
		existing_order = _local_os_by_codigo(codigo)
		if existing_order is not None and existing_order.is_cancelled():
			cursor.close()
			conn.close()
			return jsonify({"error": f"A OS {codigo} foi cancelada no Computicket e não pode ser finalizada novamente."}), 409
		if unico_status in FINALIZED_UNICO_STATUSES:
			if existing_order:
				cursor.close()
				conn.close()
				return jsonify({
					"error": "Esta OS já está no Computicket",
					"already_in_computicket": True,
				}), 409
			executed = (servico_executado or servico_executado_atual or "").strip()
			if not executed:
				cursor.close()
				conn.close()
				return jsonify({"error": "Código e serviço executado são obrigatórios"}), 400
			return _persist_orphan_os(
				cursor=cursor,
				conn=conn,
				codigo=codigo,
				client_id=client_id,
				os_data=os_data,
				equipamento=equipamento,
				problema_descrito=problema_descrito,
				servico_executado=executed,
				observacao=observacao,
				status=unico_status,
				valor=float(valor_atual if valor_atual is not None else valor),
				fimservico=fimservico,
				tecnico_unico=tecnico_unico,
				client_data=client_data,
			)
		
		# Verificar se cliente tem flag "não cobra atendimento" para definir status
		no_charge = bool(client_data.get("extra10")) if client_data.get("extra10") is not None else False
		
		# Definir status: 3 para sem cobrança, 5 para com cobrança
		# Se o valor for maior que zero, forçamos o status 5 (com cobrança)
		if valor > 0:
			final_status = 5
			# Se o valor foi informado manualmente, desativamos a flag no_charge para este processamento
			if no_charge:
				no_charge = False
		else:
			final_status = 3 if no_charge else 5

		# Validar regras de produtos, quando aplicável
		from ..models import SystemConfig
		products_required = (SystemConfig.get('os_products_required', 'false').lower() == 'true')
		if final_status == 5 and products_required and (not produtos or len(produtos) == 0):
			cursor.close()
			conn.close()
			return jsonify({"error": "Não é permitido finalizar a OS sem produtos."}), 400

		product_details, product_error = validate_products(cursor, produtos)
		if product_error:
			cursor.close()
			conn.close()
			return jsonify({"error": product_error}), 400
		product_details = product_details or []
		has_products = len(product_details) > 0
		products_total = round(
			sum(float(p.get("preco", 0)) * float(p.get("quantidade", 0)) for p in product_details),
			2,
		)
		# O valor do serviço (quando cobrável) sempre vai para o Contas a Receber (PS);
		# os produtos vão exclusivamente para o Pedido de Faturamento (DAV), sem duplicar no Contas a Receber.
		gerou_financeiro = 1 if (valor > 0 and not no_charge) else 0
		
		# Salvar estado do autocommit antes de começar as operações
		# Rollback para garantir que não há transação aberta das consultas anteriores
		conn.rollback()
		original_autocommit = conn.autocommit
		conn.autocommit = False  # Iniciar transação explícita
		
		try:
			# Atualizar ordem de serviço com todos os campos necessários
			from ..uniplus_jobs import agent_enabled, enqueue_and_wait
			from ..services.faturamento_products import get_external_user_data

			if agent_enabled():
				ext_uid, ext_rid = (None, None)
				try:
					ext_uid, ext_rid = get_external_user_data(cursor, current_user)
				except Exception:
					pass
				payload = {
					"codigo": codigo,
					"servico_executado": servico_executado,
					"valor": valor,
					"status": final_status,
					"geroufinanceiro": gerou_financeiro,
					"idusuarioentrega": current_user.id if hasattr(current_user, "id") else 1,
					"nomeresponsavelretirada": current_user.name,
					"client_id": client_id,
					"external_user_id": ext_uid,
					"external_rep_id": ext_rid,
				}
				if product_details:
					payload["create_dav"] = True
					payload["product_details"] = product_details
				result = enqueue_and_wait("finalize_ordemservico", payload, timeout=90.0)
				dav_id = result.get("dav_id")
				dav_codigo = result.get("dav_codigo")
				print(f"✅ DEBUG - OS finalizada via agente Uniplus")
			else:
				# NÃO fazer commit ainda - vamos fazer tudo em uma transação
				# para garantir que se o DAV falhar, a OS também não seja atualizada
				cursor.execute("""
					UPDATE ordemservico 
					SET servicoexecutado = %s, valor = %s, status = %s, fimservico = %s,
						geroufinanceiro = %s, impresso = 1, datahoraimpressao = %s,
						idusuarioentrega = %s, nomeresponsavelretirada = %s,
						descricaoultimoevento = %s, dataultimoevento = %s
					WHERE codigo = %s
				""", (
					servico_executado, 
					valor, 
					final_status,  # status: 3 (sem cobrança) ou 5 (com cobrança)
					datetime.now(),  # fimservico
					gerou_financeiro,  # geroufinanceiro (serviço ou pedido de faturamento de produtos)
					datetime.now(),  # datahoraimpressao
					current_user.id if hasattr(current_user, 'id') else 1,  # idusuarioentrega
					current_user.name,  # nomeresponsavelretirada
					f"Ordem de serviço {codigo} finalizada",  # descricaoultimoevento
					datetime.now(),  # dataultimoevento
					codigo
				))

				# Se houver produtos, criar DAV e seus itens de forma transacional
				dav_id = None
				dav_codigo = None
				
				print(f"🔍 DEBUG DAV - final_status: {final_status}, product_details: {len(product_details) if product_details else 0}")
				print(f"🔍 DEBUG DAV - client_id: {client_id}, codigo OS: {codigo}")
				if product_details:
					try:
						dav_id, dav_codigo = create_dav(
							cursor,
							client_id=client_id,
							reference_label="OS",
							reference_code=str(codigo),
							product_details=product_details,
							local_user=current_user,
						)
					except ValueError as e:
						conn.rollback()
						cursor.close()
						conn.close()
						return jsonify({"error": str(e)}), 400
				
				# Commit de tudo junto (OS + DAV se houver) - feito no bloco try principal
				conn.commit()
				print(f"✅ DEBUG - Commit realizado com sucesso! OS atualizada e DAV criado (se houver)")
			
		except Exception as e:
			# Rollback em caso de erro
			conn.rollback()
			msg = str(e)
			print(f"❌ DEBUG - Erro na transação: {msg}")
			import traceback
			traceback.print_exc()
			
			# Mensagens de erro específicas
			if "inexistente" in msg.lower() or "inativo" in msg.lower():
				cursor.close()
				conn.close()
				return jsonify({"error": f"Produto inexistente ou inativo: {msg}"}), 400
			if "dav já existe" in msg.lower() or "duplicar" in msg.lower():
				cursor.close()
				conn.close()
				return jsonify({"error": "Não é permitido duplicar DAV para a mesma OS"}), 400
			if "cliente" in msg.lower() and "não" in msg.lower():
				cursor.close()
				conn.close()
				return jsonify({"error": msg}), 400
			if "quantidade" in msg.lower() or "preço" in msg.lower():
				cursor.close()
				conn.close()
				return jsonify({"error": msg}), 400
			
			# Erro genérico
			cursor.close()
			conn.close()
			return jsonify({"error": f"Erro ao finalizar OS: {msg}"}), 500
		finally:
			# Restaurar autocommit original
			# Restaurar autocommit original se a conexão ainda estiver aberta
			if not conn.closed:
				conn.autocommit = original_autocommit
		
		# Verificar se cliente tem contrato
		has_contract = bool(client_data.get("extra9")) if client_data.get("extra9") else False
		
		# Regras de geração de documento financeiro e PDF na finalização da OS:
		# - Se valor > 0 (e não mensalista/isento): lança o valor do serviço no Contas a Receber (PS)
		#   + PDF combinado (PS + Recibo de Entrega). Se houver produtos, eles já foram enviados
		#   exclusivamente ao Pedido de Faturamento (DAV), sem duplicar produtos no Contas a Receber.
		# - Se não houver cobrança de serviço (valor == 0 ou mensalista) e houver produtos:
		#   gera apenas Pedido de Faturamento (DAV, já criado acima) + PDF agrupado (Pedido + Recibo),
		#   sem lançar título em `financeiro` (Contas a Receber).
		# - Caso contrário: gera apenas o Recibo de Entrega.
		ps_generated = False
		ps_file = None
		ps_number = None
		billing_order_generated = False
		delivery_success = False
		delivery_result = None
		ps_warning = None
		client_name = (client_data.get("nome") or "").strip() or "Cliente não informado"
		
		if valor > 0 and not no_charge:
			try:
				print(f"🔧 Iniciando geração de PS para OS {codigo} - Valor serviço: {valor}, Cliente: {client_id}")
				
				# Usar sempre o ID da entidade do cliente
				# Não importa se tem CPF/CNPJ ou não
				id_entity = client_id
				
				print(f"📊 Inserindo dados nos bancos - ID Entity: {id_entity}")
				success, result_data = insert_ps_with_transaction_control(
					id_entity, 
					{
						"client_name": client_name,
						"address_street": client_data.get("endereco", ""),
						"address_number": client_data.get("numeroendereco", ""),
						"phone": client_data.get("celular", ""),
						"responsible_name": current_user.name,  # usuário logado
						"description_service": servico_executado
					}, 
					valor, 
					codigo,
					f"OS #{codigo}",
					servico_executado
				)
				
				print(f"📊 Resultado inserção bancos - Success: {success}, Document: {result_data}")
				
				document = None
				final_os = codigo
				if success:
					document, final_os = result_data
				elif str(result_data or "").startswith(PS_DOCUMENT_CONFLICT):
					# Finalização parcial anterior já registrou a PS no Unico —
					# reutiliza o documento em vez de abortar sem gravar no SQLite.
					document = str(result_data)[len(PS_DOCUMENT_CONFLICT):].strip() or None
					final_os = codigo
					ps_warning = f"PS já existia no Unico; reutilizando {document}"
					print(f"⚠️ {ps_warning}")
				else:
					# Falha real de registro: ainda assim persistimos a OS no SQLite
					# (já finalizada no Postgres). Sem redirect — a API web espera JSON.
					ps_warning = str(result_data or "Falha ao registrar PS no Unico")
					print(f"❌ {ps_warning}")
				
				if document:
					ps_number = document
					print(f"📄 Número da PS gerado: {ps_number}, OS final: {final_os}")
					
					# Gerar PDF combinado (PS + Recibo de Entrega)
					print(f"📄 Gerando PDF combinado - PS: {ps_number}, OS: {final_os}")
					success, result = generateCombinedPSAndDeliveryReceipt(
						ps_number=ps_number,
						os_number=final_os,
						client_name=client_name,
						client_social=client_name,
						client_social_revenue=client_data.get("cnpjcpf") or "",
						address_street=client_data.get("endereco", ""),
						address_number=client_data.get("numeroendereco", ""),
						phone=client_data.get("celular", ""),
						responsible_name=current_user.name,
						equipment=equipamento or "Equipamento",
						service_executed=servico_executado,
						total=valor,
						delivery_date=datetime.now().strftime('%d/%m/%Y'),
						solicitado_por=client_name,
						products=product_details
					)
					
					print(f"📄 Resultado geração PDF - Success: {success}, File: {result}")
					
					if success:
						ps_generated = True
						ps_file = result
						delivery_success = True
						delivery_result = result
						print(f"✅ PS e Recibo gerados com sucesso: {result}")
					else:
						# Documento Unico ok; PDF falhou — ainda marca PS para listagem
						ps_generated = True
						print(f"❌ Falha na geração do PDF: {result}")
						if not ps_warning:
							ps_warning = f"PS registrada, mas PDF não gerado: {result}"
			except Exception as e:
				print(f"❌ Erro ao gerar PS: {e}")
				import traceback
				traceback.print_exc()
				ps_warning = ps_warning or f"Erro ao gerar PS: {e}"

			if has_products and not delivery_success:
				try:
					ok_combined, res_combined = generateCombinedBillingOrderAndDeliveryReceipt(
						ps_number=ps_number,
						os_number=codigo,
						client_name=client_name,
						client_social=client_name,
						client_social_revenue=client_data.get("cnpjcpf") or "",
						address_street=client_data.get("endereco", ""),
						address_number=client_data.get("numeroendereco", ""),
						phone=client_data.get("celular", ""),
						responsible_name=current_user.name,
						equipment=equipamento or "Equipamento",
						service_executed=servico_executado,
						delivery_date=datetime.now().strftime('%d/%m/%Y'),
						products=product_details,
						dav_codigo=dav_codigo,
						contract_name=client_data.get("extra9") or "",
						solicitado_por=client_name,
						service_value=valor,
						no_charge=False,
					)
					if ok_combined:
						billing_order_generated = True
						delivery_success = True
						delivery_result = res_combined
				except Exception as e:
					print(f"❌ Erro ao gerar PDF do pedido de faturamento (fallback): {e}")
		elif has_products:
			try:
				print(f"📦 Gerando PDF agrupado (Pedido de Faturamento #{dav_codigo} + Recibo) sem Contas a Receber - OS {codigo}")
				ok_combined, res_combined = generateCombinedBillingOrderAndDeliveryReceipt(
					ps_number=None,
					os_number=codigo,
					client_name=client_name,
					client_social=client_name,
					client_social_revenue=client_data.get("cnpjcpf") or "",
					address_street=client_data.get("endereco", ""),
					address_number=client_data.get("numeroendereco", ""),
					phone=client_data.get("celular", ""),
					responsible_name=current_user.name,
					equipment=equipamento or "Equipamento",
					service_executed=servico_executado,
					delivery_date=datetime.now().strftime('%d/%m/%Y'),
					products=product_details,
					dav_codigo=dav_codigo,
					contract_name=client_data.get("extra9") or "",
					solicitado_por=client_name,
					service_value=0.0,
					no_charge=no_charge,
				)
				if ok_combined:
					billing_order_generated = True
					delivery_success = True
					delivery_result = res_combined
					print(f"✅ Pedido de faturamento + Recibo agrupados gerados com sucesso: {res_combined}")
				else:
					ps_warning = f"Pedido de faturamento criado no Unico, mas PDF não gerado: {res_combined}"
					print(f"❌ {ps_warning}")
			except Exception as e:
				print(f"❌ Erro ao gerar PDF do pedido de faturamento: {e}")
				import traceback
				traceback.print_exc()
				ps_warning = f"Erro ao gerar PDF do pedido de faturamento: {e}"

			if not delivery_success:
				try:
					delivery_success, delivery_result = generateDeliveryReceipt(
						os_number=codigo,
						client_name=client_name,
						equipment=equipamento or "Equipamento",
						delivery_date=datetime.now().strftime('%d/%m/%Y'),
						responsible_name=current_user.name,
						service_executed=servico_executado,
						products=product_details
					)
				except Exception as e:
					print(f"❌ Erro ao gerar recibo de entrega (fallback): {e}")
		else:
			# Sem cobrança de serviço e sem produtos: gerar apenas o recibo de entrega
			print(f"📄 Gerando apenas recibo de entrega - OS: {codigo} (Valor: {valor}, No Charge: {no_charge})")
			try:
				delivery_success, delivery_result = generateDeliveryReceipt(
					os_number=codigo,
					client_name=client_name,
					equipment=equipamento or "Equipamento",
					delivery_date=datetime.now().strftime('%d/%m/%Y'),
					responsible_name=current_user.name,
					service_executed=servico_executado,
					products=product_details
				)
				print(f"📄 Resultado recibo de entrega - Success: {delivery_success}, File: {delivery_result}")
			except Exception as e:
				print(f"❌ Erro ao gerar recibo de entrega: {e}")
				import traceback
				traceback.print_exc()
		
		cursor.close()
		conn.close()
		
		print(f"🎯 RESUMO FINALIZAÇÃO OS {codigo}:")
		print(f"   - PS Gerada: {ps_generated}")
		print(f"   - Arquivo PS: {ps_file}")
		print(f"   - Número PS: {ps_number}")
		print(f"   - Recibo Gerado: {delivery_success}")
		print(f"   - Arquivo Recibo: {delivery_result}")
		print(f"   - Tem Contrato: {has_contract}")
		print(f"   - Sem Cobrança: {no_charge}")
		print(f"   - Status Final: {final_status}")
		print(f"   - Aviso PS: {ps_warning}")
		
		# Sempre persistir no SQLite — a listagem web (/api/web/service-orders) lê daqui
		try:
			existing_order = ServiceOrder.query.filter_by(codigo=codigo).first()
			if existing_order:
				existing_order.service_executed = servico_executado
				existing_order.value = valor
				existing_order.products_value = products_total
				existing_order.dav_id = dav_id
				existing_order.dav_codigo = dav_codigo
				existing_order.status = final_status
				existing_order.ps_generated = bool(ps_number) or ps_generated
				existing_order.delivery_receipt_generated = delivery_success
				if ps_number:
					existing_order.ps_number = ps_number
				if ps_file:
					existing_order.ps_file = ps_file
				if delivery_result:
					existing_order.delivery_file = delivery_result
				existing_order.completion_date = datetime.now()
				existing_order.technician_id = current_user.id if hasattr(current_user, 'id') else None
				existing_order.technician_name = current_user.name
				existing_order.no_charge = no_charge
				existing_order.has_contract = has_contract
				if product_details:
					existing_order.observations = (existing_order.observations or "") + f"\n{products_summary(product_details)}"
			else:
				service_order = ServiceOrder(
					codigo=codigo,
					client_id=client_id,
					client_name=client_name,
					client_document=client_data.get("cnpjcpf"),
					client_phone=client_data.get("celular"),
					client_address=client_data.get("endereco"),
					client_address_number=client_data.get("numeroendereco"),
					equipment=equipamento or "Equipamento não informado",
					problem_description=problema_descrito or "Problema não descrito",
					service_executed=servico_executado,
					observations=observacao or "",
					value=valor,
					products_value=products_total,
					dav_id=dav_id,
					dav_codigo=dav_codigo,
					ps_number=ps_number,
					ps_generated=bool(ps_number) or ps_generated,
					delivery_receipt_generated=delivery_success,
					status=final_status,
					no_charge=no_charge,
					has_contract=has_contract,
					opening_date=os_data,
					completion_date=datetime.now(),
					technician_id=current_user.id if hasattr(current_user, 'id') else None,
					technician_name=current_user.name,
					ps_file=ps_file,
					delivery_file=delivery_result if delivery_success else None
				)
				db.session.add(service_order)
				if product_details:
					service_order.observations = (service_order.observations or "") + f"\n{products_summary(product_details)}"
			
			db.session.commit()
			print(f"Ordem de serviço {codigo} salva no SQLite com sucesso")
		except Exception as e:
			db.session.rollback()
			print(f"Erro ao salvar ordem de serviço no SQLite: {e}")
			import traceback
			traceback.print_exc()
			return jsonify({
				"error": f"OS finalizada no Unico, mas falhou ao salvar no Computicket (lista): {e}",
				"final_status": final_status,
				"ps_number": ps_number,
				"ps_warning": ps_warning,
			}), 500
		
		# Montar mensagem de retorno
		message = "Ordem de serviço finalizada com sucesso"
		
		# Adicionar informação sobre o status
		if no_charge:
			message += f" - Status: {final_status} (mão de obra sem cobrança)"
		else:
			message += f" - Status: {final_status} (finalizada com cobrança)"
		
		if ps_generated and ps_file:
			message += f" - PS e recibo de entrega gerados juntos: {ps_number}"
			if has_products:
				dav_label = f" #{dav_codigo}" if dav_codigo else ""
				message += f" - Pedido de faturamento{dav_label} criado no Unico para os produtos"
		elif ps_number:
			message += f" - Título registrado no Contas a Receber: {ps_number}"
			if has_products:
				dav_label = f" #{dav_codigo}" if dav_codigo else ""
				message += f" - Pedido de faturamento{dav_label} criado no Unico para os produtos"
		elif billing_order_generated and delivery_result:
			dav_label = f" #{dav_codigo}" if dav_codigo else ""
			message += f" - Pedido de faturamento{dav_label} criado no Unico e impresso junto ao recibo de entrega (sem lançar no Contas a Receber)"
		elif delivery_success:
			message += " - Recibo de entrega gerado"
		
		if valor > 0 and no_charge and not has_products:
			message += " - PS de serviço não gerada (cliente com contrato 'não cobra atendimento')"
		elif valor == 0 and not has_products:
			message += " - PS não gerada (valor zero)"
		
		if ps_warning:
			message += f" - Aviso: {ps_warning}"
		
		return jsonify({
			"message": message,
			"ps_generated": bool(ps_number) or ps_generated,
			"billing_order_generated": billing_order_generated,
			"ps_file": ps_file,
			"ps_number": ps_number,
			"delivery_generated": delivery_success,
			"delivery_file": delivery_result if delivery_success else None,
			"has_contract": has_contract,
			"no_charge": no_charge,
			"final_status": final_status,
			"dav_id": dav_id,
			"dav_codigo": dav_codigo,
			"products_value": products_total,
			"ps_warning": ps_warning,
		})
		
	except Exception as e:
		return jsonify({"error": f"Erro ao finalizar ordem de serviço: {str(e)}"}), 500


@bp.route("/<int:order_id>")
@login_required
def view_service_order(order_id):
	"""Visualizar ordem de serviço específica"""
	service_order = ServiceOrder.query.get_or_404(order_id)
	return render_template("service_orders/view.html", service_order=service_order)


def _os_utc_now_naive() -> datetime:
	"""Agora em UTC sem tzinfo (mesmo formato de ServiceOrder.completion_date)."""
	from ..timezone_utils import brasilia_to_utc, get_brasilia_now
	return brasilia_to_utc(get_brasilia_now()).replace(tzinfo=None)


@bp.route("/<int:order_id>/cancel", methods=["POST"])
@login_required
def api_cancel_service_order(order_id: int):
	"""Cancela uma OS e exclui sua movimentação financeira (PS) no Unico e no Computicket.

	Regras:
	- Somente administradores (a ação apaga lançamento financeiro no ERP).
	- Motivo obrigatório; quem/quando/motivo ficam registrados na OS.
	- 404 se não existir; 409 se já cancelada ou em estado não cancelável (só OS
	  finalizadas, status 3/5, existem localmente); 409 também se a PS já foi
	  baixada/paga no Unico (estorne lá primeiro).
	- Ordem: (1) confere o Unico (somente leitura); (2) aplica o cancelamento local
	  na sessão (flush, sem commit); (3) exclui a PS no Unico; (4) commit local.
	  Se o Unico falhar → rollback e 502, nada muda localmente. Se o Unico já não tiver
	  a PS, é tratado como sucesso (idempotente). OS sem PS: lado financeiro ignorado.
	- Local: soft-delete — a OS permanece com status Cancelada; PS/valor saem das
	  listagens/relatórios (ps_generated=False, ps_number=None, value=0) e os valores
	  originais ficam em cancelled_ps_number/cancelled_value para auditoria.
	"""
	if not current_user.has_role("admin"):
		return jsonify({"error": "Apenas administradores podem cancelar ordens de serviço."}), 403

	data = request.get_json(silent=True) or {}
	reason = str(data.get("reason") or "").strip()
	if not reason:
		return jsonify({"error": "Informe o motivo do cancelamento da OS."}), 400

	order = ServiceOrder.query.filter_by(id=order_id).with_for_update().first()
	if order is None:
		return jsonify({"error": "Ordem de serviço não encontrada."}), 404
	if order.is_cancelled():
		return jsonify({"error": f"A OS {order.codigo} já está cancelada."}), 409
	if order.status not in FINALIZED_UNICO_STATUSES:
		return jsonify({
			"error": f"A OS {order.codigo} está em um estado que não permite cancelamento (status {order.status}).",
		}), 409

	ps_number = (order.ps_number or "").strip() or None

	if ps_number:
		try:
			check_finance_ps_deletable(ps_number)
		except UnicoFinanceBlocked as exc:
			return jsonify({"error": str(exc)}), 409
		except Exception as exc:
			current_app.logger.exception("Falha ao consultar PS %s da OS #%s no Unico", ps_number, order_id)
			return jsonify({
				"error": f"Não foi possível consultar o Unico: {exc}",
				"details": "A OS foi preservada. Verifique a conexão com o Unico.",
			}), 502

	previous_status = order.status
	previous_value = float(order.value or getattr(order, "products_value", 0) or 0)
	unico_deleted = None
	try:
		order.cancelled_at = _os_utc_now_naive()
		order.cancelled_by_id = getattr(current_user, "id", None)
		order.cancellation_reason = reason
		order.cancelled_prev_status = previous_status
		order.cancelled_ps_number = ps_number
		order.cancelled_value = previous_value
		order.status = ServiceOrder.OS_STATUS_CANCELADA
		order.value = 0.0
		order.products_value = 0.0
		order.ps_generated = False
		order.ps_number = None
		db.session.flush()

		if ps_number:
			unico_deleted = delete_finance_ps(ps_number)
			order.cancelled_unico_deleted = unico_deleted
		db.session.commit()
	except Exception as exc:
		db.session.rollback()
		current_app.logger.exception("Falha ao cancelar OS #%s", order_id)
		return jsonify({
			"error": f"Não foi possível cancelar a OS: {exc}",
			"details": (
				"A OS local foi preservada. Verifique a conexão com o Unico e tente novamente."
				if ps_number else None
			),
		}), 502

	current_app.logger.info(
		"OS %s (#%s) cancelada por %s. PS=%s excluídos_unico=%s motivo=%s",
		order.codigo, order.id, getattr(current_user, "name", None), ps_number, unico_deleted, reason,
	)
	if ps_number:
		if unico_deleted == 0:
			finance_msg = f" PS {ps_number} já não existia no Unico; movimentação removida do Computicket."
		else:
			finance_msg = f" Movimentação financeira (PS {ps_number}) excluída do Unico e do Computicket."
	else:
		finance_msg = " A OS não tinha movimentação financeira."
	return jsonify({
		"success": True,
		"message": f"OS {order.codigo} cancelada com sucesso." + finance_msg,
		"service_order": {
			"id": order.id,
			"codigo": order.codigo,
			"status": order.status,
			"status_text": order.status_text(),
			"cancelled_at": order.cancelled_at.isoformat() if order.cancelled_at else None,
			"cancelled_by_id": order.cancelled_by_id,
			"cancellation_reason": order.cancellation_reason,
			"cancelled_ps_number": order.cancelled_ps_number,
			"unico_deleted": unico_deleted,
		},
	})


@bp.route("/pdf/<filename>")
@login_required
def serve_pdf(filename):
	"""Serve PDF files for printing"""
	try:
		# Caminho base da pasta PS (caminho absoluto)
		from .ps import _ps_root, find_ps_file_path
		ps_path = _ps_root()
		
		# Verificar se o arquivo existe na pasta ps-do-dia
		pdf_path = ps_path / "ps-do-dia" / filename
		if not pdf_path.exists():
			found = find_ps_file_path(filename)
			if found:
				pdf_path = found
			else:
				return jsonify({"error": "Arquivo PDF não encontrado"}), 404
		
		# Verificar se o arquivo está dentro da pasta PS
		if not pdf_path.resolve().is_relative_to(ps_path.resolve()):
			return jsonify({"error": "Acesso negado"}), 403
		
		# Enviar o arquivo PDF
		return send_file(str(pdf_path), as_attachment=False, mimetype='application/pdf')
		
	except Exception as e:
		return jsonify({"error": f"Erro ao abrir PDF: {str(e)}"}), 500
