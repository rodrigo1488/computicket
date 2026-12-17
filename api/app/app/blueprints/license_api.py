"""Validacao de licenca do sistema de estoque (Clipp) via contratos.

GET /api/licenca/validar?serial=XXXX   (Authorization: Bearer <COMPUTICKET_LICENSE_TOKEN>)
"""
import hmac
import os

from flask import Blueprint, jsonify, request

from ..models import ClientContract

bp = Blueprint("license_api", __name__, url_prefix="/api/licenca")


def _token_ok() -> bool:
	expected = (os.environ.get("COMPUTICKET_LICENSE_TOKEN") or "").strip()
	if not expected:
		return False
	header = request.headers.get("Authorization", "")
	provided = header[7:].strip() if header.lower().startswith("bearer ") else ""
	return hmac.compare_digest(provided, expected)


@bp.get("/validar")
def validar():
	if not _token_ok():
		return jsonify({"valido": False, "mensagem": "Nao autorizado"}), 401

	serial = (request.args.get("serial") or "").strip().upper()
	if not serial:
		return jsonify({"valido": False, "mensagem": "Serial nao informado"}), 400

	record = ClientContract.query.filter_by(serial_clipp=serial).first()
	if not record:
		return jsonify({"valido": False, "mensagem": "Serial nao vinculado a nenhum contrato"}), 404

	# Regra: contrato com status ativo
	if record.status != "ativo":
		return jsonify({
			"valido": False,
			"mensagem": "Contrato inativo. Renove sua licenca.",
			"cliente": record.external_client_name,
		})

	return jsonify({
		"valido": True,
		"mensagem": "Licenca valida",
		"cliente": record.external_client_name,
		"numero_acessos": 1,
		"validade": record.end_date.strftime("%Y-%m-%d") if record.end_date else None,
	})
