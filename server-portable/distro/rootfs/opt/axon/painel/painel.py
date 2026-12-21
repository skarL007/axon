#!/usr/bin/env python3
"""Painel do dono do Axon portatil (v2).

Servidor HTTP minimo (100% biblioteca padrao Python 3) preso em 127.0.0.1: abre
no navegador do PC do servidor e nunca pelo link publico (o Caddy nao o expoe).
Toda chamada da API exige o token do painel (gerado por axon-start.sh em
/opt/axon/segredos.env) e um Host local, o que barra outros sites abertos no
navegador e DNS rebinding.
"""
import base64
from collections import deque
import hashlib
import hmac
import json
import os
import re
import shutil
import socket
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

RAIZ = Path(os.environ.get('AXON_RAIZ', '/opt/axon'))
SEGREDOS = RAIZ / 'segredos.env'
PAGINA = Path(__file__).with_name('index.html')
PORTA = int(os.environ.get('PAINEL_PORTA', '8095'))
# No Mac o painel roda num container e a porta e publicada so em 127.0.0.1 do Mac.
BIND = os.environ.get('PAINEL_BIND', '127.0.0.1')
# Onde as portas do Axon respondem (no Mac: host.docker.internal).
HOST_LOCAL = os.environ.get('AXON_HOST_LOCAL', '127.0.0.1')
MSG_SEM_TOKEN = 'abra o painel pelo atalho Axon - Painel Admin'
HOSTS_OK = {f'127.0.0.1:{PORTA}', f'localhost:{PORTA}'}
ORIGENS_OK = {f'http://{h}' for h in HOSTS_OK}

# Chave errada demais em pouco tempo = alguem tentando adivinhar: trava a API.
FALHAS_MAX, FALHAS_JANELA, TRAVA_SEG = 20, 300, 300
_falhas: list[float] = []
_travado_ate = [0.0]

# Perfis de qualidade da transmissao de tela: (resolucao maxima, kbps).
PERFIS_TELA = {
    '720': (720, 4000),
    '1080': (1080, 8000),
    '1440': (1440, 14000),
}
RESOLUCOES_ATE = {
    540: [540],
    720: [540, 720],
    1080: [540, 720, 1080],
    1440: [540, 720, 1080, 1440],
    2160: [540, 720, 1080, 1440, 2160],
}

SERVICOS_LOGS_OK = frozenset({
    'axon',
    'axon-caddy',
    'axon-livekit',
    'axon-livekit-ponte',
    'axon-link',
    'axon-tunnel',
    'axon-komodo',
})

CABECALHOS_SEGUROS = {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), usb=(), payment=(), interest-cohort=()',
    'Cache-Control': 'no-store',
}

_CTRL_QUEBRA_RE = re.compile(r'[\x00-\x1f\x7f\x85\u2028\u2029]')
_CONF_PROIBIDO_RE = re.compile(r'[\x00-\x1f\x7f\x85\u2028\u2029"\'`$;\\]')
_DOMINIO_RE = re.compile(
    r'^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?'
    r'(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$'
)
_BACKUP_ID_RE = re.compile(r'^[A-Za-z0-9._-]{3,80}$')
_SNOWFLAKE_ID_RE = re.compile(r'^\d{1,25}$')
_USUARIO_RE = re.compile(r'^[A-Za-z0-9_.-]{1,64}$')
_ETAPA_RE = re.compile(r'ETAPA=(\d+)/(\d+):(.*)')
_PASSO_RE = re.compile(r'->\s*Passo\s+(\d+)(?:/(\d+))?\s*[:\-–—]?\s*(.*)', flags=re.I)

_SEGREDO_KV_RE = re.compile(
    r'(?i)\b([A-Z0-9_]{0,32}?(?:SENHA|PASSWORD|PASSWD|TOKEN|SECRET|API_KEY|APIKEY|JWT|PRIVATE_KEY|COOKIE)[A-Z0-9_]{0,32})'
    r'(["\']?[ \t]{0,8}[=:][ \t]{0,8})(?:"[^"\r\n]{0,512}"|\'[^\'\r\n]{0,512}\'|[^\s,;}"\'\]\r\n]{1,512})'
)
_AUTH_HEADER_RE = re.compile(
    r'(?i)(\bauthorization[ \t]{0,8}[:=][ \t]{0,8}(?:bearer[ \t]{1,8})?|\bbearer[ \t]{1,8})[A-Za-z0-9._~+/=-]{6,512}'
)
_PAINEL_LINHA_RE = re.compile(r'(?m)^PAINEL=.*$')
_FRAG_TOKEN_RE = re.compile(r'(#t=)[A-Za-z0-9._~+/=-]{6,512}')
_QUERY_SECRET_RE = re.compile(r'(?i)([?&](?:token|key|secret|password|senha)=)[^&\s]{1,512}')
_MAX_LINHA_REDACAO = 8192


def _hosts_ok() -> set[str]:
    return {f'127.0.0.1:{PORTA}', f'localhost:{PORTA}'}


def _origens_ok() -> set[str]:
    return {f'http://{h}' for h in _hosts_ok()}


def _valor_conf_seguro(v: str, max_len: int = 256) -> bool:
    return len(v) <= max_len and not _CONF_PROIBIDO_RE.search(v)


def _valida_dominio(v: str) -> bool:
    if v == '':
        return True
    return _valor_conf_seguro(v, 253) and bool(_DOMINIO_RE.fullmatch(v))


def _valida_livekit_url(v: str) -> bool:
    if v == '':
        return True
    if not _valor_conf_seguro(v, 256) or not v.startswith('wss://'):
        return False
    if any(ch.isspace() for ch in v):
        return False
    u = urllib.parse.urlsplit(v)
    return u.scheme == 'wss' and bool(u.hostname) and not u.username and not u.password


def _valida_max_upload_mb(v: str) -> bool:
    return bool(re.fullmatch(r'\d{1,4}', v)) and 1 <= int(v) <= 1000


def _valida_sim_nao(v: str) -> bool:
    return v in ('sim', 'nao')


def _valida_token_segredo(v: str, min_len: int = 4, max_len: int = 512) -> bool:
    if v == '':
        return True
    return _valor_conf_seguro(v, max_len) and min_len <= len(v) <= max_len and not any(ch.isspace() for ch in v)


# Chaves do axon.conf que o painel pode mudar, e como validar cada uma.
CONF_EDITAVEL = {
    'NOME_SERVIDOR': lambda v: 1 <= len(v) <= 32 and _valor_conf_seguro(v, 32),
    'CADASTRO_ABERTO': _valida_sim_nao,
    'LINK_PUBLICO': _valida_sim_nao,
    'DOMINIO': _valida_dominio,
    'CLOUDFLARE_TUNNEL_TOKEN': lambda v: _valida_token_segredo(v, min_len=8, max_len=512),
    'LIVEKIT_CLOUD_URL': _valida_livekit_url,
    'LIVEKIT_CLOUD_KEY': lambda v: _valida_token_segredo(v, min_len=3, max_len=128),
    'LIVEKIT_CLOUD_SECRET': lambda v: _valida_token_segredo(v, min_len=8, max_len=256),
    'MAX_UPLOAD_MB': _valida_max_upload_mb,
    'KOMODO': _valida_sim_nao,
    'AUTO_UPDATE_CHECK': _valida_sim_nao,
}

# Chaves que exigem religar os containers via axon-start.sh quando mudam.
CONF_INFRA = frozenset({
    'LINK_PUBLICO',
    'DOMINIO',
    'CLOUDFLARE_TUNNEL_TOKEN',
    'LIVEKIT_CLOUD_URL',
    'LIVEKIT_CLOUD_KEY',
    'LIVEKIT_CLOUD_SECRET',
    'KOMODO',
})

CONF_BOOL = frozenset({
    'CADASTRO_ABERTO',
    'LINK_PUBLICO',
    'KOMODO',
    'AUTO_UPDATE_CHECK',
})

_SEGREDOS_CHAVES_REDIGIR = (
    'ADMIN_SENHA',
    'PAINEL_TOKEN',
    'JWT_SECRET',
    'LIVEKIT_LOCAL_SECRET',
    'KOMODO_DB_SENHA',
    'KOMODO_JWT_SECRET',
    'KOMODO_WEBHOOK_SECRET',
    'KOMODO_ADMIN_SENHA',
)
_CONF_CHAVES_REDIGIR = (
    'CLOUDFLARE_TUNNEL_TOKEN',
    'LIVEKIT_CLOUD_KEY',
    'LIVEKIT_CLOUD_SECRET',
)


def csp_da_pagina(html: str) -> str:
    """CSP sem 'unsafe-inline': libera so o <script> e o <style> desta pagina,
    pelo hash. Qualquer script injetado (ou atributo style/onclick) e barrado."""
    def hashes(tag: str) -> str:
        # o navegador troca CRLF por LF antes de calcular o hash
        blocos = re.findall(rf'<{tag}>(.*?)</{tag}>', html.replace('\r\n', '\n'), flags=re.S)
        return ' '.join("'sha256-" + base64.b64encode(hashlib.sha256(b.encode()).digest()).decode() + "'"
                        for b in blocos) or "'none'"
    return (f"default-src 'none'; script-src {hashes('script')}; style-src {hashes('style')}; "
            "img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; "
            "frame-ancestors 'none'")


def _nova_tarefa_vazia() -> dict:
    return {
        'nome': None,
        'rodando': False,
        'ok': None,
        'etapaAtual': 0,
        'totalEtapas': 0,
        'labelEtapa': '',
        'log': '',
        'inicio': 0.0,
        'fim': 0.0,
    }


_tarefa = _nova_tarefa_vazia()
_trava = threading.Lock()
_atualizacao_cache = {'dados': None, 'quando': 0.0}
ATUALIZACAO_CACHE_SEG = 6 * 3600

_token_cache = {'token': '', 'quando': 0.0, 'user_id': ''}
_admin_auth_erro = [False]
_stats_cache = {'dados': None, 'quando': 0.0}
STATS_CACHE_SEG = 15

_cpu_prev: list[tuple[int, int] | None] = [None]
_historico_recursos: deque[dict] = deque(maxlen=60)
HISTORICO_INTERVALO_SEG = 30
_backup_check_cache: dict[tuple[str, int, int], bool] = {}

BACKUPS_MANTER_MAX = 10


class AdminAuthError(RuntimeError):
    """Indica falha de autenticacao admin (401/403) por senha trocada no app."""


class CredenciaisInvalidasError(RuntimeError):
    """Credenciais de login rejeitadas pelo Axon (HTTP 401)."""


def _split_linhas_crlf(texto: str) -> list[str]:
    """Divide texto apenas em LF/CRLF (nunca em U+0085/U+2028/U+2029)."""
    if not texto:
        return []
    return re.split(r'\r?\n', re.sub(r'\r?\n$', '', texto))


def le_env(caminho: Path) -> dict[str, str]:
    dados: dict[str, str] = {}
    try:
        for linha in _split_linhas_crlf(caminho.read_text(encoding='utf-8')):
            if '=' in linha and not linha.lstrip().startswith('#'):
                k, v = linha.split('=', 1)
                v = v.rstrip('\r\n')
                if len(v) >= 2 and v[0] == v[-1] and v[0] in ('"', "'"):
                    v = v[1:-1]
                dados[k.strip()] = v
    except FileNotFoundError:
        pass
    return dados


def _escreve_atomico(caminho: Path, conteudo: bytes, modo: int | None = None,
                     preservar_dono: bool = False) -> None:
    caminho.parent.mkdir(parents=True, exist_ok=True)
    dono = caminho.stat() if preservar_dono and caminho.exists() else None
    fd, tmp_nome = tempfile.mkstemp(prefix=f'.{caminho.name}.', dir=str(caminho.parent))
    tmp = Path(tmp_nome)
    try:
        with os.fdopen(fd, 'wb') as f:
            f.write(conteudo)
            f.flush()
            os.fsync(f.fileno())
        if modo is not None:
            os.chmod(tmp, modo)
        if dono is not None and hasattr(os, 'geteuid') and os.geteuid() == 0:
            try:
                os.chown(tmp, dono.st_uid, dono.st_gid)
            except OSError:
                pass
        os.replace(tmp, caminho)
    except Exception:
        try:
            tmp.unlink(missing_ok=True)
        except OSError:
            pass
        raise


def grava_segredos(mudancas: dict[str, str]) -> None:
    """Atualiza chaves em segredos.env com escrita atomica e chmod 600."""
    bruto = SEGREDOS.read_text(encoding='utf-8') if SEGREDOS.exists() else ''
    linhas = _split_linhas_crlf(bruto)
    faltando = dict(mudancas)
    for i, linha in enumerate(linhas):
        if '=' in linha and not linha.lstrip().startswith('#'):
            chave = linha.split('=', 1)[0].strip()
            if chave in faltando:
                linhas[i] = f'{chave}={faltando.pop(chave)}'
    for k, v in faltando.items():
        linhas.append(f'{k}={v}')
    conteudo = ('\n'.join(linhas) + '\n').encode('utf-8')
    _escreve_atomico(SEGREDOS, conteudo, modo=0o600)


def pacote() -> Path | None:
    try:
        texto = (RAIZ / '.pacote').read_text(encoding='utf-8').strip()
        return Path(texto) if texto else None
    except FileNotFoundError:
        return None


def le_conf() -> dict[str, str]:
    pkg = pacote()
    if not pkg:
        return {}
    dados: dict[str, str] = {}
    try:
        for linha in _split_linhas_crlf((pkg / 'axon.conf').read_text(encoding='utf-8')):
            m = re.match(r'^\s*([A-Z_]+)\s*=(.*)$', linha)
            if m:
                dados[m.group(1)] = m.group(2).strip().strip('"')
    except FileNotFoundError:
        pass
    return dados


def grava_conf(mudancas: dict[str, str]) -> None:
    """Troca so as linhas CHAVE=valor pedidas, mantendo comentarios e o CRLF."""
    pkg = pacote()
    if not pkg:
        raise RuntimeError('pasta do pacote desconhecida; abra o Axon Servidor de novo')
    arq = pkg / 'axon.conf'
    bruto = arq.read_bytes().decode('utf-8') if arq.exists() else ''
    nl = '\r\n' if '\r\n' in bruto else '\n'
    linhas = _split_linhas_crlf(bruto)
    faltando = dict(mudancas)
    for i, linha in enumerate(linhas):
        m = re.match(r'^\s*([A-Z_]+)\s*=', linha)
        if m and m.group(1) in faltando:
            linhas[i] = f'{m.group(1)}={faltando.pop(m.group(1))}'
    for k, v in faltando.items():
        linhas.append(f'{k}={v}')
    _escreve_atomico(arq, (nl.join(linhas) + nl).encode('utf-8'), preservar_dono=True)


def redige_segredos(texto: str) -> str:
    """Remove tokens, senhas e credenciais de logs, tarefas e diagnosticos."""
    if not texto:
        return ''
    linhas_in = re.split(r'(\r?\n)', texto)
    linhas_out: list[str] = []
    for parte in linhas_in:
        if parte in ('\n', '\r\n', ''):
            linhas_out.append(parte)
            continue
        curta = parte[:_MAX_LINHA_REDACAO]
        curta = _PAINEL_LINHA_RE.sub('PAINEL=[REDACTED]', curta)
        curta = _AUTH_HEADER_RE.sub(r'\1[REDACTED]', curta)
        curta = _SEGREDO_KV_RE.sub(r'\1\2[REDACTED]', curta)
        curta = _FRAG_TOKEN_RE.sub(r'\1[REDACTED]', curta)
        curta = _QUERY_SECRET_RE.sub(r'\1[REDACTED]', curta)
        linhas_out.append(curta)
    out = ''.join(linhas_out)
    seg = le_env(SEGREDOS)
    conf = le_conf()
    literais = [seg.get(k, '') for k in _SEGREDOS_CHAVES_REDIGIR] + [conf.get(k, '') for k in _CONF_CHAVES_REDIGIR]
    for valor in sorted({v for v in literais if len(v) >= 6}, key=len, reverse=True):
        out = out.replace(valor, '[REDACTED]')
    return out


def docker(*args: str, timeout: int = 30) -> str:
    r = subprocess.run(['docker', *args], capture_output=True, text=True, timeout=timeout)
    return r.stdout


def containers() -> list[dict]:
    try:
        saida = docker('ps', '-a', '--filter', 'label=com.docker.compose.project=axon',
                       '--format', '{{.Names}}\t{{.State}}\t{{.Status}}')
    except (OSError, subprocess.SubprocessError):
        return []
    itens = []
    for linha in saida.splitlines():
        partes = linha.split('\t')
        if len(partes) == 3:
            itens.append({'nome': partes[0], 'estado': partes[1], 'status': partes[2]})
    return sorted(itens, key=lambda c: c['nome'])


def link_publico() -> str:
    conf = le_conf()
    if conf.get('DOMINIO') and conf.get('CLOUDFLARE_TUNNEL_TOKEN'):
        return 'https://' + re.sub(r'^https?://', '', conf['DOMINIO']).split('/')[0]
    if conf.get('LINK_PUBLICO', 'sim').lower() in ('nao', 'não', 'false', '0', 'no'):
        return ''
    try:
        host = (RAIZ / '.link-publico').read_text(encoding='utf-8').strip()
        # 'api.' e o servico que cria o tunel, gravado por engano por versoes antigas.
        return f'https://{host}' if host and not host.startswith('api.') else ''
    except FileNotFoundError:
        return ''


def porta_axon() -> str:
    return le_env(RAIZ / 'compose.env').get('AXON_PORTA', '8090')


def _porta_int(valor: str, padrao: int) -> int:
    try:
        return int(valor)
    except (TypeError, ValueError):
        return padrao


def api_axon(metodo: str, caminho: str, corpo=None, token: str | None = None, timeout: int = 15):
    url = f'http://{HOST_LOCAL}:{porta_axon()}{caminho}'
    dados = json.dumps(corpo).encode('utf-8') if corpo is not None else None
    req = urllib.request.Request(url, data=dados, method=metodo)
    req.add_header('Content-Type', 'application/json')
    if token:
        req.add_header('Authorization', f'Bearer {token}')
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            texto = r.read().decode('utf-8', errors='replace') or 'null'
            try:
                return r.status, json.loads(texto)
            except ValueError:
                return r.status, texto
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.loads(e.read().decode('utf-8', errors='replace') or 'null')
        except ValueError:
            return e.code, None


def _msg_erro_axon(resp, status: int, contexto: str = 'o Axon recusou o pedido') -> str:
    if isinstance(resp, dict):
        msg = resp.get('error') or resp.get('message') or resp.get('erro')
        if isinstance(msg, str) and msg.strip():
            return f'{contexto} (HTTP {status}): {msg.strip()[:200]}'
    return f'{contexto} (HTTP {status})'


def _login_admin() -> tuple[str, str]:
    seg = le_env(SEGREDOS)
    try:
        usuario = (RAIZ / '.admin-ok').read_text(encoding='utf-8').strip()
    except FileNotFoundError:
        raise RuntimeError('a conta de administrador ainda nao foi criada')
    status, resp = api_axon('POST', '/api/auth/login', {'username': usuario, 'password': seg.get('ADMIN_SENHA', '')})
    if status in (401, 403):
        with _trava:
            _admin_auth_erro[0] = True
            _token_cache.update(token='', quando=0.0, user_id='')
        raise AdminAuthError(
            'nao consegui entrar como administrador: a senha do admin foi trocada no app. '
            'Use "Reconectar painel" para informar a senha atual.'
        )
    if status != 200 or not isinstance(resp, dict) or 'token' not in resp:
        raise RuntimeError(f'nao consegui entrar como administrador (HTTP {status})')
    user_id = ''
    if isinstance(resp.get('user'), dict):
        user_id = str(resp['user'].get('id') or '')
    with _trava:
        _admin_auth_erro[0] = False
    return str(resp['token']), user_id


def token_admin(novo: bool = False) -> str:
    """Sessao do admin no Axon, reaproveitada por 10 min: entrar a cada clique
    esbarra no limite de logins do app (e enche o historico de sessoes)."""
    with _trava:
        if not novo and _token_cache['token'] and time.time() - _token_cache['quando'] < 600:
            return _token_cache['token']
    tok, user_id = _login_admin()
    with _trava:
        _token_cache.update(token=tok, quando=time.time(), user_id=user_id)
    return tok


def admin_user_id_atual() -> str:
    with _trava:
        uid = _token_cache['user_id']
    if uid:
        return uid
    try:
        status, resp = api_admin('GET', '/api/auth/me')
        if status == 200 and isinstance(resp, dict):
            user = resp.get('user') if isinstance(resp.get('user'), dict) else resp
            uid = str(user.get('id') or '')
            if uid:
                with _trava:
                    _token_cache['user_id'] = uid
            return uid
    except (RuntimeError, OSError, urllib.error.URLError):
        pass
    return ''


def api_admin(metodo: str, caminho: str, corpo=None, timeout: int = 15):
    status, resp = api_axon(metodo, caminho, corpo, token=token_admin(), timeout=timeout)
    if status == 401:  # sessao expirou ou senha trocada: tenta uma vez de novo
        status, resp = api_axon(metodo, caminho, corpo, token=token_admin(novo=True), timeout=timeout)
    return status, resp


def reconectar_admin(usuario_req: str | None, senha: str) -> dict:
    """Valida novas credenciais admin no Axon, atualiza segredos.env e .admin-ok."""
    if not isinstance(senha, str) or not senha or len(senha) > 256 or _CTRL_QUEBRA_RE.search(senha):
        raise ValueError('senha invalida')
    usuario = (usuario_req or '').strip()
    if not usuario:
        try:
            usuario = (RAIZ / '.admin-ok').read_text(encoding='utf-8').strip()
        except FileNotFoundError:
            usuario = ''
    if not usuario or not _USUARIO_RE.fullmatch(usuario):
        raise ValueError('usuario de administrador invalido')

    status, resp = api_axon('POST', '/api/auth/login', {'username': usuario, 'password': senha})
    if status != 200 or not isinstance(resp, dict) or not resp.get('token'):
        raise CredenciaisInvalidasError('usuario ou senha invalidos no Axon')
    tok = str(resp['token'])
    user_id = str(resp.get('user', {}).get('id') or '') if isinstance(resp.get('user'), dict) else ''

    # Confirma que a conta realmente possui privilegio de administrador.
    st_adm, _ = api_axon('GET', '/api/settings/instance', token=tok)
    if st_adm != 200:
        raise PermissionError('esta conta nao tem permissao de administrador')

    grava_segredos({'ADMIN_SENHA': senha})
    _escreve_atomico(RAIZ / '.admin-ok', (usuario + '\n').encode('utf-8'))
    with _trava:
        _token_cache.update(token=tok, quando=time.time(), user_id=user_id)
        _admin_auth_erro[0] = False
        _stats_cache.update(dados=None, quando=0.0)
    return {'ok': True, 'admin': usuario}


def _b64url(dados: bytes) -> str:
    return base64.urlsafe_b64encode(dados).rstrip(b'=').decode('ascii')


def gera_jwt_livekit(api_key: str, api_secret: str, ttl_seg: int = 60, agora: int | None = None) -> str:
    """Gera JWT HS256 (stdlib puro) com permissao roomList para o LiveKit Twirp."""
    ts = int(time.time() if agora is None else agora)
    cabecalho = _b64url(json.dumps({'alg': 'HS256', 'typ': 'JWT'}, separators=(',', ':')).encode('utf-8'))
    corpo = _b64url(json.dumps({
        'iss': api_key,
        'nbf': ts - 5,
        'exp': ts + ttl_seg,
        'video': {'roomList': True},
    }, separators=(',', ':')).encode('utf-8'))
    entrada = f'{cabecalho}.{corpo}'
    assinatura = _b64url(hmac.new(api_secret.encode('utf-8'), entrada.encode('ascii'), hashlib.sha256).digest())
    return f'{entrada}.{assinatura}'


def _livekit_twirp_url() -> str:
    if os.environ.get('AXON_VOZ_REDE', '').strip() == 'ponte':
        host = 'livekit-ponte:7890'
    else:
        host = f'{HOST_LOCAL}:7890'
    return f'http://{host}/twirp/livekit.RoomService/ListRooms'


def consulta_livekit_salas(timeout: float = 2.0) -> tuple[bool, list[dict]]:
    """Consulta salas ativas no LiveKit local via Twirp (fail-safe se desligado/cloud)."""
    conf = le_conf()
    if conf.get('LIVEKIT_CLOUD_URL'):
        return False, []
    seg = le_env(SEGREDOS)
    lk_key = seg.get('LIVEKIT_LOCAL_KEY', '')
    lk_secret = seg.get('LIVEKIT_LOCAL_SECRET', '')
    if not lk_key or not lk_secret:
        return False, []
    try:
        tok = gera_jwt_livekit(lk_key, lk_secret)
        req = urllib.request.Request(_livekit_twirp_url(), data=b'{}', method='POST')
        req.add_header('Content-Type', 'application/json')
        req.add_header('Authorization', f'Bearer {tok}')
        with urllib.request.urlopen(req, timeout=timeout) as r:
            if r.status != 200:
                return False, []
            dados = json.loads(r.read().decode('utf-8', errors='replace') or '{}')
    except (OSError, urllib.error.URLError, ValueError, TimeoutError):
        return False, []
    salas = []
    if isinstance(dados, dict) and isinstance(dados.get('rooms'), list):
        for sala in dados['rooms']:
            if not isinstance(sala, dict):
                continue
            nome = str(sala.get('name') or '')
            raw_n = sala.get('num_participants', sala.get('numParticipants', 0))
            try:
                participantes = max(0, int(raw_n or 0))
            except (TypeError, ValueError):
                participantes = 0
            if participantes > 0:
                salas.append({'nome': nome, 'participantes': participantes})
    return True, salas


def _stats_admin_cached(online: bool) -> dict:
    """Busca totalUsuarios, storageBytes e maxUploadSizeMb com cache de 15s (fail-safe)."""
    agora = time.time()
    with _trava:
        cached = _stats_cache['dados']
        if cached is not None and agora - _stats_cache['quando'] < STATS_CACHE_SEG:
            return dict(cached)
        auth_erro = _admin_auth_erro[0]
    if not online or auth_erro:
        return {'totalUsuarios': None, 'storageBytes': None, 'maxUploadSizeMb': None}

    res = {'totalUsuarios': None, 'storageBytes': None, 'maxUploadSizeMb': None}
    try:
        st_u, resp_u = api_admin('GET', '/api/admin/users?page=1&pageSize=1', timeout=5)
        if st_u == 200 and isinstance(resp_u, dict) and isinstance(resp_u.get('total'), int):
            res['totalUsuarios'] = resp_u['total']
        st_s, resp_s = api_admin('GET', '/api/admin/storage/stats', timeout=5)
        if st_s == 200 and isinstance(resp_s, dict) and isinstance(resp_s.get('totalSize'), (int, float)):
            res['storageBytes'] = int(resp_s['totalSize'])
        st_i, resp_i = api_admin('GET', '/api/settings/instance', timeout=5)
        if st_i == 200 and isinstance(resp_i, dict) and isinstance(resp_i.get('maxUploadSizeMb'), int):
            res['maxUploadSizeMb'] = resp_i['maxUploadSizeMb']
    except (AdminAuthError, RuntimeError, OSError, urllib.error.URLError, TimeoutError):
        pass

    with _trava:
        _stats_cache.update(dados=dict(res), quando=agora)
    return res


def atividade(online: bool) -> dict:
    _, salas = consulta_livekit_salas(timeout=2.0)
    stats = _stats_admin_cached(online)
    return {
        'salasAtivas': len(salas),
        'emChamada': sum(s['participantes'] for s in salas),
        'salas': salas,
        'totalUsuarios': stats['totalUsuarios'],
        'storageBytes': stats['storageBytes'],
    }


def _parse_linha_etapa(linha: str) -> tuple[int, int, str] | None:
    m = _ETAPA_RE.search(linha)
    if m:
        return int(m.group(1)), int(m.group(2)), m.group(3).strip()
    m2 = _PASSO_RE.search(linha)
    if m2:
        atual = int(m2.group(1))
        total = int(m2.group(2)) if m2.group(2) else 8
        return atual, total, m2.group(3).strip()
    return None


def _registra_linha_tarefa(linha: str) -> None:
    if linha.startswith('PAINEL='):  # a chave do painel nao vai para a tela
        return
    etapa = _parse_linha_etapa(linha)
    limpa = redige_segredos(linha)
    with _trava:
        if etapa is not None:
            _tarefa['etapaAtual'], _tarefa['totalEtapas'], _tarefa['labelEtapa'] = etapa
        _tarefa['log'] = (_tarefa['log'] + limpa)[-6000:]


def roda_tarefa(nome: str, comando: list[str]) -> bool:
    with _trava:
        if _tarefa['rodando']:
            return False
        _tarefa.update(
            nome=nome,
            rodando=True,
            ok=None,
            etapaAtual=0,
            totalEtapas=0,
            labelEtapa='',
            log='',
            inicio=time.time(),
            fim=0.0,
        )

    def corre():
        try:
            cwd = str(RAIZ) if RAIZ.is_dir() else None
            p = subprocess.Popen(
                comando,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                cwd=cwd,
            )
            if p.stdout is not None:
                for linha in p.stdout:
                    _registra_linha_tarefa(linha)
            ok = p.wait() == 0
        except Exception as e:  # noqa: BLE001 - qualquer falha vira mensagem para o dono
            ok = False
            _registra_linha_tarefa(f'\n{e}\n')
        with _trava:
            _tarefa.update(rodando=False, ok=ok, fim=time.time())

    threading.Thread(target=corre, daemon=True).start()
    return True


def roda_tarefa_fn(nome: str, fn, ja_reservada: bool = False) -> bool:
    """Executa uma tarefa em Python em background emitindo linhas/etapas no mesmo estado."""
    with _trava:
        if not ja_reservada:
            if _tarefa['rodando']:
                return False
            _tarefa.update(
                nome=nome,
                rodando=True,
                ok=None,
                etapaAtual=0,
                totalEtapas=0,
                labelEtapa='',
                log='',
                inicio=time.time(),
                fim=0.0,
            )

    def corre():
        try:
            ok = bool(fn(_registra_linha_tarefa))
        except Exception as e:  # noqa: BLE001
            ok = False
            _registra_linha_tarefa(f'\nERRO: {e}\n')
        with _trava:
            _tarefa.update(rodando=False, ok=ok, fim=time.time())

    threading.Thread(target=corre, daemon=True).start()
    return True


def religar() -> list[str]:
    pkg = pacote()
    if not pkg:
        raise RuntimeError('pasta do pacote desconhecida; abra o Axon Servidor de novo')
    return ['bash', str(RAIZ / 'axon-start.sh'), str(pkg)]


def checa_atualizacao(forcar: bool = False) -> dict:
    """Consulta axon-update.sh check --json (com cache de 6h, ou imediato se forcar=True)."""
    agora = time.time()
    with _trava:
        if not forcar and _atualizacao_cache['dados'] is not None and agora - _atualizacao_cache['quando'] < ATUALIZACAO_CACHE_SEG:
            return dict(_atualizacao_cache['dados'])
    script = RAIZ / 'axon-update.sh'
    if not script.is_file():
        return {'estado': 'erro', 'erro': 'axon-update.sh nao encontrado nesta instalacao'}
    try:
        r = subprocess.run(['bash', str(script), 'check', '--json'], capture_output=True, text=True, timeout=30)
        dados = json.loads(r.stdout.strip() or '{}')
        if not isinstance(dados, dict) or 'estado' not in dados:
            dados = {'estado': 'erro', 'erro': (r.stderr or 'resposta invalida do atualizador').strip()[:200]}
    except Exception as e:  # noqa: BLE001 - falha de rede nunca derruba o painel
        dados = {'estado': 'erro', 'erro': str(e)[:200]}
    dados['verificadoEm'] = int(agora)
    with _trava:
        _atualizacao_cache.update(dados=dados, quando=agora)
    return dict(dados)


def link_no_log(texto: str) -> str:
    """Ultimo link de tunel rapido num log do cloudflared, ou ''.

    O log tambem cita https://api.trycloudflare.com/tunnel (o servico que cria o
    tunel) quando a criacao falha; esse NAO e o link do servidor.
    """
    achados = [a for a in re.findall(r'https://([a-z0-9-]+)\.trycloudflare\.com', texto) if a != 'api']
    return f'https://{achados[-1]}.trycloudflare.com' if achados else ''


def link_do_tunel() -> str:
    """Endereco que o tunel rapido esta usando agora (so desta execucao do container)."""
    argumentos = ['docker', 'logs']
    inicio = subprocess.run(['docker', 'inspect', '-f', '{{.State.StartedAt}}', 'axon-link'],
                            capture_output=True, text=True, timeout=20).stdout.strip()
    if inicio:
        argumentos += ['--since', inicio]
    r = subprocess.run([*argumentos, 'axon-link'], capture_output=True, text=True, timeout=20)
    return link_no_log(r.stdout + r.stderr)


def link_erro() -> str:
    """Por que o link publico ainda nao saiu (escrito por axon-start.sh), ou ''."""
    try:
        return (RAIZ / '.link-erro').read_text(encoding='utf-8').strip()
    except FileNotFoundError:
        return ''


def inicializacao_livre() -> bool:
    """True se nenhum axon-start.sh esta rodando agora (ele segura esse lock)."""
    try:
        import fcntl  # so existe em Linux/Mac, onde o painel roda
        with open(RAIZ / '.axon-start.lock', 'a') as f:
            try:
                fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except OSError:
                return False
            fcntl.flock(f, fcntl.LOCK_UN)
        return True
    except Exception:  # noqa: BLE001 - na duvida, nao atropela uma subida em andamento
        return False


def vigia_link() -> None:
    """O tunel rapido muda de endereco quando reinicia sozinho (queda de rede,
    PC acordou, Docker religou), e o app ficaria com o endereco antigo. O
    painel percebe e reaplica tudo com o link novo, sem o dono fazer nada."""
    while True:
        time.sleep(30)
        try:
            conf = le_conf()
            if conf.get('DOMINIO') and conf.get('CLOUDFLARE_TUNNEL_TOKEN'):
                continue
            if conf.get('LINK_PUBLICO', 'sim').lower() != 'sim' or not pacote():
                continue
            with _trava:
                if _tarefa['rodando']:
                    continue
            antigo = link_publico()
            atual = link_do_tunel()
            if not antigo:
                if atual and inicializacao_livre():
                    roda_tarefa('Link publico saiu; atualizando', religar())
                continue
            if atual and atual != antigo:
                roda_tarefa('Link publico mudou; atualizando', religar())
        except Exception:  # noqa: BLE001 - o vigia nunca derruba o painel
            pass


# ---- Backups SQLite seguros --------------------------------------------------

def backups_dir() -> Path:
    return RAIZ / 'backups'


def valida_backup_id(ident: str) -> Path:
    if not isinstance(ident, str) or not _BACKUP_ID_RE.fullmatch(ident) or '..' in ident or ident in ('.', '..'):
        raise ValueError('identificador de backup invalido')
    base = backups_dir().resolve()
    alvo = (base / ident).resolve()
    if alvo.parent != base:
        raise ValueError('caminho de backup fora da pasta permitida')
    return alvo


def _origem_backup(nome: str) -> str:
    if nome.startswith('manual-'):
        return 'manual'
    if nome.startswith('antes-restaurar-'):
        return 'pre-restore'
    return 'pre-update'


def _verifica_sqlite(caminho_db: Path, completo: bool = False) -> bool:
    if not caminho_db.is_file():
        return False
    try:
        st = caminho_db.stat()
    except OSError:
        return False
    if st.st_size <= 0:
        return False
    chave = (str(caminho_db), st.st_mtime_ns, st.st_size)
    if not completo:
        with _trava:
            cached = _backup_check_cache.get(chave)
        if cached is not None:
            return cached
    ok = False
    con = None
    try:
        con = sqlite3.connect(f'file:{caminho_db}?mode=ro', uri=True, timeout=5)
        pragma = 'PRAGMA integrity_check;' if completo else 'PRAGMA quick_check;'
        row = con.execute(pragma).fetchone()
        ok = bool(row and str(row[0]).lower() == 'ok')
    except sqlite3.Error:
        ok = False
    finally:
        if con is not None:
            con.close()
    with _trava:
        if len(_backup_check_cache) > 128:
            _backup_check_cache.clear()
        _backup_check_cache[chave] = ok
    return ok


def lista_backups() -> list[dict]:
    base = backups_dir()
    if not base.is_dir():
        return []
    itens = []
    try:
        entradas = list(base.iterdir())
    except OSError:
        return []
    for d in entradas:
        if not d.is_dir() or d.is_symlink() or not _BACKUP_ID_RE.fullmatch(d.name):
            continue
        db = d / 'backspace.db'
        if not db.is_file() or db.is_symlink():
            continue
        try:
            st = db.stat()
        except OSError:
            continue
        itens.append({
            'id': d.name,
            'origem': _origem_backup(d.name),
            'criadoEm': int(st.st_mtime),
            'tamanhoBytes': st.st_size,
            'verificado': _verifica_sqlite(db, completo=False),
        })
    itens.sort(key=lambda b: (b['criadoEm'], b['id']), reverse=True)
    return itens


def _dados_origem() -> tuple[str, str]:
    dados = le_env(RAIZ / 'compose.env').get('AXON_DADOS') or os.environ.get('AXON_DADOS') or './data'
    if dados.startswith(('/', './', '../')) or '/' in dados:
        p = Path(dados)
        if not p.is_absolute():
            p = (RAIZ / dados).resolve()
        return 'dir', str(p)
    return 'vol', dados


def _poda_backups(manter_max: int, preservar: set[Path] | None = None) -> None:
    base = backups_dir()
    if not base.is_dir():
        return
    protegidos = {p.resolve() for p in (preservar or set())}
    candidatos = []
    for d in base.iterdir():
        if not d.is_dir() or d.is_symlink():
            continue
        db = d / 'backspace.db'
        if not db.is_file():
            continue
        try:
            mtime = db.stat().st_mtime
        except OSError:
            mtime = 0.0
        candidatos.append((mtime, d.name, d))
    candidatos.sort(key=lambda t: (t[0], t[1]), reverse=True)
    for _, _, d in candidatos[manter_max:]:
        if d.resolve() in protegidos:
            continue
        shutil.rmtree(d, ignore_errors=True)


def cria_backup_sqlite(prefixo: str = 'manual', manter_max: int = BACKUPS_MANTER_MAX,
                       preservar_extra: Path | None = None) -> dict:
    """Cria backup SQLite online (WAL-safe, PRAGMA integrity_check) sem derrubar o Axon."""
    base = backups_dir()
    base.mkdir(parents=True, exist_ok=True)
    carimbo = time.strftime('%Y%m%d-%H%M%S')
    bk = base / f'{prefixo}-{carimbo}'
    seq = 2
    while bk.exists():
        bk = base / f'{prefixo}-{carimbo}-{seq}'
        seq += 1
    bk.mkdir(parents=True, exist_ok=True)
    dst_db = bk / 'backspace.db'
    tipo, origem = _dados_origem()
    try:
        if tipo == 'dir':
            src_db = Path(origem) / 'backspace.db'
            if not src_db.is_file():
                raise RuntimeError('banco SQLite ainda nao encontrado nesta instalacao')
            src = sqlite3.connect(str(src_db), timeout=15)
            dst = sqlite3.connect(str(dst_db), timeout=15)
            try:
                src.backup(dst)
            finally:
                dst.close()
                src.close()
            if not _verifica_sqlite(dst_db, completo=True):
                raise RuntimeError('backup falhou no PRAGMA integrity_check')
            (bk / '.tipo').write_text(f'dir:{origem}\n', encoding='utf-8')
        else:
            r = subprocess.run(
                [
                    'docker', 'run', '--rm',
                    '-u', '0:0',
                    '-v', f'{origem}:/src:ro',
                    '-v', f'{bk}:/dst',
                    '--entrypoint', 'sh',
                    'axon:portatil', '-c',
                    'set -e; [ -f /src/backspace.db ] || exit 42; cp -a /src/backspace.db* /dst/',
                ],
                capture_output=True,
                text=True,
                timeout=120,
            )
            if r.returncode == 42:
                raise RuntimeError('banco SQLite ainda nao encontrado no volume Docker')
            if r.returncode != 0:
                raise RuntimeError(f'falha ao copiar SQLite do volume Docker: {r.stderr.strip()[:200]}')
            clean_db = bk / 'backspace.clean.db'
            src = sqlite3.connect(str(dst_db), timeout=15)
            dst = sqlite3.connect(str(clean_db), timeout=15)
            try:
                src.backup(dst)
            finally:
                dst.close()
                src.close()
            os.replace(clean_db, dst_db)
            for suf in ('-wal', '-shm'):
                Path(f'{dst_db}{suf}').unlink(missing_ok=True)
            if not _verifica_sqlite(dst_db, completo=True):
                raise RuntimeError('backup de volume falhou no PRAGMA integrity_check')
            (bk / '.tipo').write_text(f'vol:{origem}\n', encoding='utf-8')
    except Exception:
        shutil.rmtree(bk, ignore_errors=True)
        raise

    protegidos = {bk}
    if preservar_extra is not None:
        protegidos.add(preservar_extra)
    _poda_backups(manter_max, preservar=protegidos)
    st = dst_db.stat()
    return {
        'id': bk.name,
        'origem': _origem_backup(bk.name),
        'criadoEm': int(st.st_mtime),
        'tamanhoBytes': st.st_size,
        'verificado': True,
    }


def _espera_health(timeout_seg: int = 60) -> bool:
    limite = time.time() + timeout_seg
    while time.time() < limite:
        try:
            st, _ = api_axon('GET', '/api/health', timeout=3)
            if st == 200:
                return True
        except (OSError, urllib.error.URLError, TimeoutError):
            pass
        time.sleep(1.5)
    return False


def inicia_restauracao_backup(ident: str) -> dict:
    bk = valida_backup_id(ident)
    db_origem = bk / 'backspace.db'
    if not db_origem.is_file() or db_origem.is_symlink():
        raise ValueError('backup nao encontrado')
    if not _verifica_sqlite(db_origem, completo=True):
        raise ValueError('arquivo de backup corrompido (integrity_check falhou)')
    with _trava:
        if _tarefa['rodando']:
            raise RuntimeError('ja tem uma acao rodando; espere terminar')
        _tarefa.update(
            nome=f'Restaurando backup {bk.name}',
            rodando=True,
            ok=None,
            etapaAtual=0,
            totalEtapas=4,
            labelEtapa='Criando backup de seguranca',
            log='',
            inicio=time.time(),
            fim=0.0,
        )

    try:
        pre_backup_id = ''
        try:
            pre = cria_backup_sqlite('antes-restaurar', manter_max=BACKUPS_MANTER_MAX, preservar_extra=bk)
            pre_backup_id = pre['id']
        except RuntimeError:
            # Instalacao vazia sem banco atual ainda: prossegue sem pre-backup.
            pass

        tipo, destino = _dados_origem()

        def _executa(log):
            log(f'ETAPA=1/4:Backup de seguranca concluido ({pre_backup_id or "sem banco previo"})\n')
            log('ETAPA=2/4:Parando container axon\n')
            r_stop = subprocess.run(['docker', 'stop', 'axon'], capture_output=True, text=True, timeout=60)
            if r_stop.returncode != 0 and 'No such container' not in (r_stop.stderr or ''):
                log(f'Aviso ao parar container axon: {r_stop.stderr.strip()}\n')

            log('ETAPA=3/4:Restaurando backspace.db\n')
            if tipo == 'dir':
                alvo_dir = Path(destino)
                alvo_dir.mkdir(parents=True, exist_ok=True)
                for suf in ('-wal', '-shm'):
                    (alvo_dir / f'backspace.db{suf}').unlink(missing_ok=True)
                tmp_alvo = alvo_dir / 'backspace.db.restaurando'
                shutil.copy2(db_origem, tmp_alvo)
                destino_db = alvo_dir / 'backspace.db'
                os.replace(tmp_alvo, destino_db)
                if hasattr(os, 'geteuid') and os.geteuid() == 0:
                    for p_own in (alvo_dir, destino_db):
                        try:
                            os.chown(p_own, 1000, 1000)
                        except OSError:
                            pass
            else:
                r_vol = subprocess.run(
                    [
                        'docker', 'run', '--rm',
                        '-u', '0:0',
                        '-v', f'{destino}:/dst',
                        '-v', f'{bk}:/src:ro',
                        '--entrypoint', 'sh',
                        'axon:portatil', '-c',
                        'set -e; rm -f /dst/backspace.db-wal /dst/backspace.db-shm; '
                        'cp -a /src/backspace.db /dst/backspace.db.restaurando; '
                        'mv -f /dst/backspace.db.restaurando /dst/backspace.db; '
                        'chown 1000:1000 /dst/backspace.db',
                    ],
                    capture_output=True,
                    text=True,
                    timeout=120,
                )
                if r_vol.returncode != 0:
                    log(f'ERRO ao restaurar volume Docker: {r_vol.stderr.strip()}\n')
                    return False

            log('ETAPA=4/4:Religando axon e validando saude\n')
            r_start = subprocess.run(['docker', 'start', 'axon'], capture_output=True, text=True, timeout=60)
            if r_start.returncode != 0:
                log(f'ERRO ao religar axon: {r_start.stderr.strip()}\n')
                return False
            if not _espera_health(timeout_seg=60):
                log('ERRO: /api/health nao respondeu apos restauracao\n')
                return False
            with _trava:
                _token_cache.update(token='', quando=0.0, user_id='')
                _stats_cache.update(dados=None, quando=0.0)
            log('Restauracao concluida e servidor saudavel.\n')
            return True

        roda_tarefa_fn(f'Restaurando backup {bk.name}', _executa, ja_reservada=True)
    except Exception:
        with _trava:
            _tarefa.update(rodando=False, ok=False, fim=time.time())
        raise
    return {'ok': True, 'backupPreRestauracao': pre_backup_id}


# ---- Estado, Recursos e Telemetria -------------------------------------------

def estado() -> dict:
    conf = le_conf()
    seg = le_env(SEGREDOS)
    comp = le_env(RAIZ / 'compose.env')
    instancia = {}
    try:
        status, resp = api_axon('GET', '/api/instance/info', timeout=5)
        if status == 200 and isinstance(resp, dict):
            instancia = resp
    except (urllib.error.URLError, TimeoutError, ConnectionError, OSError):
        pass
    online = bool(instancia)
    try:
        admin = (RAIZ / '.admin-ok').read_text(encoding='utf-8').strip()
    except FileNotFoundError:
        admin = ''

    ativ = atividade(online)
    stats = _stats_admin_cached(online)
    backups = lista_backups()
    ultimo_backup = backups[0] if backups else None

    try:
        conf_max_upload = int(conf.get('MAX_UPLOAD_MB', '90'))
    except ValueError:
        conf_max_upload = 90
    max_upload_mb = stats.get('maxUploadSizeMb') or conf_max_upload
    if not isinstance(max_upload_mb, int) or max_upload_mb < 1:
        max_upload_mb = 90

    with _trava:
        tarefa = dict(_tarefa)
        auth_erro = _admin_auth_erro[0]

    p_axon_str = porta_axon()
    lp = link_publico()
    return {
        'link': lp,
        'linkErro': '' if lp else link_erro(),
        'local': f'http://localhost:{p_axon_str}',
        'portaAxon': _porta_int(p_axon_str, 8090),
        'portaPainel': PORTA,
        'komodo': f'http://localhost:{comp.get("KOMODO_PORTA", "9121")}',
        'temKomodo': 'komodo' in comp.get('COMPOSE_PROFILES', 'komodo').split(','),
        'nome': instancia.get('name') or conf.get('NOME_SERVIDOR', 'Axon'),
        'versao': instancia.get('version', ''),
        'commit': instancia.get('commit', ''),
        'online': online,
        'cadastroAberto': instancia.get('registrationOpen', conf.get('CADASTRO_ABERTO', 'sim') == 'sim'),
        'linkPublicoLigado': conf.get('LINK_PUBLICO', 'sim').lower() not in ('nao', 'não', 'false', '0', 'no'),
        'dominioFixo': bool(conf.get('DOMINIO') and conf.get('CLOUDFLARE_TUNNEL_TOKEN')),
        'dominio': conf.get('DOMINIO', ''),
        'temTunnelToken': bool(conf.get('CLOUDFLARE_TUNNEL_TOKEN')),
        'vozExterna': bool(conf.get('LIVEKIT_CLOUD_URL')),
        'livekitCloudUrl': conf.get('LIVEKIT_CLOUD_URL', ''),
        'temLivekitCloudKey': bool(conf.get('LIVEKIT_CLOUD_KEY')),
        'temLivekitCloudSecret': bool(conf.get('LIVEKIT_CLOUD_SECRET')),
        'maxUploadMb': max_upload_mb,
        'autoUpdateCheck': conf.get('AUTO_UPDATE_CHECK', 'sim').lower() not in ('nao', 'não', 'false', '0', 'no'),
        'admin': admin,
        'adminAuthErro': auth_erro,
        'temSenhas': bool(seg.get('ADMIN_SENHA')),
        'atividade': ativ,
        'ultimoBackup': ultimo_backup,
        'containers': containers(),
        'tarefa': {
            'nome': tarefa['nome'],
            'rodando': tarefa['rodando'],
            'ok': tarefa['ok'],
            'etapaAtual': tarefa['etapaAtual'],
            'totalEtapas': tarefa['totalEtapas'],
            'labelEtapa': tarefa['labelEtapa'],
            'log': tarefa['log'],
            'inicio': tarefa['inicio'],
            'fim': tarefa['fim'],
        },
    }


def _mib(texto: str) -> float:
    """'185.3MiB' / '1.2GiB' / '900kB' -> MiB."""
    m = re.match(r'([\d.]+)\s*([KMGT]?i?B)', texto.strip(), flags=re.I)
    if not m:
        return 0.0
    n, u = float(m.group(1)), m.group(2).upper()
    return n * {'B': 1 / 2**20, 'KB': 1 / 1024, 'KIB': 1 / 1024, 'MB': 1, 'MIB': 1,
                'GB': 1024, 'GIB': 1024, 'TB': 2**20, 'TIB': 2**20}.get(u, 1)


def le_proc_stat(caminho: Path = Path('/proc/stat')) -> tuple[int, int] | None:
    """Retorna (total_ticks, idle_ticks) da primeira linha de /proc/stat."""
    try:
        primeira = caminho.read_text(encoding='utf-8').splitlines()[0]
        partes = primeira.split()
        if not partes or partes[0] != 'cpu' or len(partes) < 5:
            return None
        nums = [int(x) for x in partes[1:]]
        idle = nums[3] + (nums[4] if len(nums) > 4 else 0)
        return sum(nums), idle
    except (OSError, ValueError, IndexError):
        return None


def calcula_cpu_pct(carga_fallback: float = 0.0, cpus: int = 1) -> float:
    """Calcula uso real de CPU (%) por delta de /proc/stat, com fallback gracioso."""
    atual = le_proc_stat()
    if atual is None:
        return round(min(100.0, max(0.0, (carga_fallback / max(1, cpus)) * 100.0)), 1)
    with _trava:
        anterior = _cpu_prev[0]
        _cpu_prev[0] = atual
    if anterior is None:
        time.sleep(0.05)
        segunda = le_proc_stat()
        if segunda is not None:
            with _trava:
                _cpu_prev[0] = segunda
            anterior, atual = atual, segunda
    if anterior is None:
        return round(min(100.0, max(0.0, (carga_fallback / max(1, cpus)) * 100.0)), 1)
    d_total = atual[0] - anterior[0]
    d_idle = atual[1] - anterior[1]
    if d_total <= 0:
        return 0.0
    uso = max(0.0, min(100.0, ((d_total - d_idle) / d_total) * 100.0))
    return round(uso, 1)


def _le_meminfo() -> dict[str, float]:
    mem: dict[str, float] = {}
    try:
        for linha in Path('/proc/meminfo').read_text(encoding='utf-8').splitlines():
            if ':' not in linha:
                continue
            k, v = linha.split(':', 1)
            mem[k] = int(v.split()[0]) / 1024
    except (OSError, ValueError, IndexError):
        pass
    return mem


def coleta_ponto_recursos() -> dict:
    mem = _le_meminfo()
    total = mem.get('MemTotal', 0.0)
    usada = max(0.0, total - mem.get('MemAvailable', 0.0)) if total > 0 else 0.0
    mem_pct = round((usada / total) * 100.0, 1) if total > 0 else 0.0
    cpus = os.cpu_count() or 1
    try:
        carga = os.getloadavg()[0]
    except OSError:
        carga = 0.0
    cpu_pct = calcula_cpu_pct(carga, cpus)
    _, salas = consulta_livekit_salas(timeout=1.5)
    ponto = {
        't': int(time.time()),
        'memPct': mem_pct,
        'cpuPct': cpu_pct,
        'emChamada': sum(s['participantes'] for s in salas),
    }
    with _trava:
        _historico_recursos.append(ponto)
    return ponto


def vigia_recursos() -> None:
    """Coleta ponto de telemetria a cada 30s (ring buffer de ate 60 pontos = 30 min)."""
    while True:
        try:
            coleta_ponto_recursos()
        except Exception:  # noqa: BLE001
            pass
        time.sleep(HISTORICO_INTERVALO_SEG)


def recursos() -> dict:
    """RAM, CPU real, disco e historico da VM do Axon e de cada container."""
    mem = _le_meminfo()
    try:
        ligado = float(Path('/proc/uptime').read_text(encoding='utf-8').split()[0])
    except (OSError, ValueError, IndexError):
        ligado = 0.0
    try:
        carga = os.getloadavg()[0]
    except OSError:
        carga = 0.0
    cpus = os.cpu_count() or 1
    cpu_pct = calcula_cpu_pct(carga, cpus)
    disco = shutil.disk_usage(str(RAIZ if RAIZ.exists() else Path('.')))
    itens = []
    try:
        saida = docker('stats', '--no-stream', '--format', '{{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}', timeout=20)
    except (OSError, subprocess.SubprocessError):
        saida = ''
    for linha in saida.splitlines():
        partes = linha.split('\t')
        if len(partes) == 3 and partes[0].startswith('axon'):
            usado, _, limite = partes[2].partition('/')
            try:
                cpu_c = float(partes[1].rstrip('%') or 0)
            except ValueError:
                cpu_c = 0.0
            itens.append({
                'nome': partes[0],
                'cpu': cpu_c,
                'memMiB': round(_mib(usado)),
                'limiteMiB': round(_mib(limite)),
            })
    with _trava:
        hist = list(_historico_recursos)
    return {
        'memTotalMiB': round(mem.get('MemTotal', 0)),
        'memUsadaMiB': round(max(0.0, mem.get('MemTotal', 0) - mem.get('MemAvailable', 0))),
        'cpus': cpus,
        'carga': round(carga, 2),
        'cpuPct': cpu_pct,
        'ligadoSeg': int(ligado),
        'discoTotalGiB': round(disco.total / 2**30, 1),
        'discoUsadoGiB': round(disco.used / 2**30, 1),
        'containers': sorted(itens, key=lambda c: c['nome']),
        'historico': hist,
    }


# ---- Diagnostico e Logs ------------------------------------------------------

def _consulta_doh(host: str, timeout: float = 3.0) -> list[str]:
    url = f'https://1.1.1.1/dns-query?name={urllib.parse.quote(host, safe="")}&type=A'
    req = urllib.request.Request(url, method='GET')
    req.add_header('Accept', 'application/dns-json')
    with urllib.request.urlopen(req, timeout=timeout) as r:
        dados = json.loads(r.read().decode('utf-8', errors='replace') or '{}')
    respostas = []
    for ans in dados.get('Answer', []) if isinstance(dados, dict) else []:
        if isinstance(ans, dict) and ans.get('data'):
            respostas.append(str(ans['data']))
    return respostas


def diagnostico() -> dict:
    """Executa bateria real de saude e devolve checklist + relatorio anonimizado."""
    itens: list[dict] = []
    conf = le_conf()
    conts = containers()
    conts_por_nome = {c['nome']: c for c in conts}

    # 1. API /api/health
    try:
        st, _ = api_axon('GET', '/api/health', timeout=3)
        if st == 200:
            itens.append({'id': 'api_health', 'titulo': 'API do Axon (/api/health)', 'status': 'ok',
                          'detalhe': f'Respondendo HTTP 200 na porta {porta_axon()}', 'acao': ''})
        else:
            itens.append({'id': 'api_health', 'titulo': 'API do Axon (/api/health)', 'status': 'erro',
                          'detalhe': f'HTTP {st} inesperado', 'acao': 'Reinicie o servidor ou verifique os logs do container axon.'})
    except (OSError, urllib.error.URLError, TimeoutError) as e:
        itens.append({'id': 'api_health', 'titulo': 'API do Axon (/api/health)', 'status': 'erro',
                      'detalhe': f'Sem resposta: {e}', 'acao': 'Verifique se o container axon está rodando e reinicie o servidor.'})

    # 2. /api/instance/info
    try:
        st, resp = api_axon('GET', '/api/instance/info', timeout=3)
        if st == 200 and isinstance(resp, dict):
            ver = resp.get('version') or '?'
            com = str(resp.get('commit') or '')[:8]
            itens.append({'id': 'instance_info', 'titulo': 'Informações da instância', 'status': 'ok',
                          'detalhe': f'Versão {ver} ({com or "sem commit"})', 'acao': ''})
        else:
            itens.append({'id': 'instance_info', 'titulo': 'Informações da instância', 'status': 'erro',
                          'detalhe': f'HTTP {st}', 'acao': 'Confira os logs do container axon.'})
    except (OSError, urllib.error.URLError, TimeoutError) as e:
        itens.append({'id': 'instance_info', 'titulo': 'Informações da instância', 'status': 'erro',
                      'detalhe': f'Indisponível: {e}', 'acao': 'Reinicie o servidor.'})

    # 3. LiveKit local ou externo
    lk_cloud = conf.get('LIVEKIT_CLOUD_URL', '')
    if lk_cloud:
        u_lk = urllib.parse.urlsplit(lk_cloud)
        host_lk = u_lk.hostname or ''
        porta_lk = u_lk.port or 443
        if not host_lk:
            itens.append({'id': 'livekit', 'titulo': 'Voz e vídeo (LiveKit Cloud)', 'status': 'erro',
                          'detalhe': 'URL do LiveKit Cloud inválida',
                          'acao': 'Corrija a URL wss:// na aba Rede, Voz & Qualidade.'})
        else:
            try:
                with socket.create_connection((host_lk, porta_lk), timeout=3):
                    pass
                itens.append({'id': 'livekit', 'titulo': 'Voz e vídeo (LiveKit Cloud)', 'status': 'ok',
                              'detalhe': f'Conexão TCP OK com {host_lk}:{porta_lk}', 'acao': ''})
            except OSError as e:
                itens.append({'id': 'livekit', 'titulo': 'Voz e vídeo (LiveKit Cloud)', 'status': 'erro',
                              'detalhe': f'Não alcançou {host_lk}: {e}',
                              'acao': 'Confira a URL wss://, firewall ou internet.'})
    else:
        ok_lk, salas = consulta_livekit_salas(timeout=2.0)
        if ok_lk:
            itens.append({'id': 'livekit', 'titulo': 'Voz e vídeo (LiveKit local)', 'status': 'ok',
                          'detalhe': f'Twirp OK ({len(salas)} sala(s) ativa(s))', 'acao': ''})
        else:
            itens.append({'id': 'livekit', 'titulo': 'Voz e vídeo (LiveKit local)', 'status': 'erro',
                          'detalhe': 'LiveKit local não respondeu na porta 7890',
                          'acao': 'Confira os logs de axon-livekit e reinicie o servidor.'})

    # 4. Túnel Cloudflare / DNS DoH 1.1.1.1
    modo_local = conf.get('LINK_PUBLICO', 'sim').lower() in ('nao', 'não', 'false', '0', 'no') and not (
        conf.get('DOMINIO') and conf.get('CLOUDFLARE_TUNNEL_TOKEN')
    )
    if modo_local:
        itens.append({'id': 'tunel_dns', 'titulo': 'Túnel e DNS público', 'status': 'ok',
                      'detalhe': 'Modo somente local configurado (LINK_PUBLICO=nao)', 'acao': ''})
    else:
        lp = link_publico()
        svc_tunel = 'axon-tunnel' if (conf.get('DOMINIO') and conf.get('CLOUDFLARE_TUNNEL_TOKEN')) else 'axon-link'
        c_tunel = conts_por_nome.get(svc_tunel)
        if not lp:
            itens.append({'id': 'tunel_dns', 'titulo': 'Túnel e DNS público', 'status': 'erro',
                          'detalhe': link_erro() or 'Link público ainda não disponível',
                          'acao': 'Verifique internet/firewall ou clique em "Novo link".'})
        else:
            host_pub = urllib.parse.urlsplit(lp).hostname or ''
            dns_ok = False
            dns_detalhe = ''
            try:
                ips = _consulta_doh(host_pub, timeout=3.0)
                dns_ok = len(ips) > 0
                dns_detalhe = f'{len(ips)} registro(s) via 1.1.1.1' if dns_ok else 'DNS ainda propagando'
            except (OSError, urllib.error.URLError, ValueError, TimeoutError) as e:
                dns_detalhe = f'DoH 1.1.1.1 indisponível: {e}'
            tunel_ok = c_tunel is not None and c_tunel.get('estado') == 'running'
            if tunel_ok and dns_ok:
                itens.append({'id': 'tunel_dns', 'titulo': 'Túnel e DNS público', 'status': 'ok',
                              'detalhe': f'{svc_tunel} ativo; {dns_detalhe}', 'acao': ''})
            elif tunel_ok:
                itens.append({'id': 'tunel_dns', 'titulo': 'Túnel e DNS público', 'status': 'aviso',
                              'detalhe': f'{svc_tunel} ativo, mas {dns_detalhe}',
                              'acao': 'Aguarde 1 minuto ou gere um novo link.'})
            else:
                itens.append({'id': 'tunel_dns', 'titulo': 'Túnel e DNS público', 'status': 'erro',
                              'detalhe': f'Container {svc_tunel} fora do ar',
                              'acao': 'Confira os logs do túnel e reinicie o servidor.'})

    # 5. SQLite quick_check
    tipo_dados, origem_dados = _dados_origem()
    if tipo_dados == 'dir':
        db_arq = Path(origem_dados) / 'backspace.db'
        if not db_arq.is_file():
            itens.append({'id': 'sqlite', 'titulo': 'Banco de dados SQLite', 'status': 'aviso',
                          'detalhe': 'Arquivo backspace.db ainda não criado', 'acao': 'Aguarde a inicialização do Axon.'})
        elif _verifica_sqlite(db_arq, completo=False):
            tam_mb = round(db_arq.stat().st_size / (1024 * 1024), 2)
            itens.append({'id': 'sqlite', 'titulo': 'Banco de dados SQLite', 'status': 'ok',
                          'detalhe': f'PRAGMA quick_check OK ({tam_mb} MiB)', 'acao': ''})
        else:
            itens.append({'id': 'sqlite', 'titulo': 'Banco de dados SQLite', 'status': 'erro',
                          'detalhe': 'PRAGMA quick_check falhou',
                          'acao': 'Restaure um backup íntegro na aba Backups & Atualizações.'})
    else:
        bks = lista_backups()
        if bks and bks[0]['verificado']:
            itens.append({'id': 'sqlite', 'titulo': 'Banco de dados SQLite', 'status': 'ok',
                          'detalhe': f'Volume Docker ({origem_dados}); último backup íntegro', 'acao': ''})
        else:
            itens.append({'id': 'sqlite', 'titulo': 'Banco de dados SQLite', 'status': 'aviso',
                          'detalhe': f'Volume Docker ({origem_dados}); crie um backup para validar integridade',
                          'acao': 'Crie um backup manual na aba Backups & Atualizações.'})

    # 6. Disco livre >= 2 GB
    disco = shutil.disk_usage(str(RAIZ if RAIZ.exists() else Path('.')))
    livre_gib = round(disco.free / 2**30, 2)
    if livre_gib >= 2.0:
        itens.append({'id': 'disco', 'titulo': 'Espaço livre em disco', 'status': 'ok',
                      'detalhe': f'{livre_gib} GiB livres', 'acao': ''})
    elif livre_gib >= 1.0:
        itens.append({'id': 'disco', 'titulo': 'Espaço livre em disco', 'status': 'aviso',
                      'detalhe': f'Apenas {livre_gib} GiB livres (recomendado >= 2 GiB)',
                      'acao': 'Libere espaço em disco antes de atualizar ou fazer backups.'})
    else:
        itens.append({'id': 'disco', 'titulo': 'Espaço livre em disco', 'status': 'erro',
                      'detalhe': f'Espaço crítico: {livre_gib} GiB livres',
                      'acao': 'Libere espaço em disco imediatamente.'})

    # 7. RAM < 90%
    mem = _le_meminfo()
    m_tot = mem.get('MemTotal', 0.0)
    m_used = max(0.0, m_tot - mem.get('MemAvailable', 0.0)) if m_tot > 0 else 0.0
    m_pct = round((m_used / m_tot) * 100.0, 1) if m_tot > 0 else 0.0
    if m_tot <= 0:
        itens.append({'id': 'memoria', 'titulo': 'Memória RAM', 'status': 'aviso',
                      'detalhe': 'Não foi possível ler /proc/meminfo', 'acao': ''})
    elif m_pct < 90.0:
        itens.append({'id': 'memoria', 'titulo': 'Memória RAM', 'status': 'ok',
                      'detalhe': f'{round(m_used)} / {round(m_tot)} MiB ({m_pct}%)', 'acao': ''})
    elif m_pct < 95.0:
        itens.append({'id': 'memoria', 'titulo': 'Memória RAM', 'status': 'aviso',
                      'detalhe': f'Uso elevado: {round(m_used)} / {round(m_tot)} MiB ({m_pct}%)',
                      'acao': 'Feche serviços extras (ex.: Komodo) ou aumente o limite de RAM.'})
    else:
        itens.append({'id': 'memoria', 'titulo': 'Memória RAM', 'status': 'erro',
                      'detalhe': f'Uso crítico: {round(m_used)} / {round(m_tot)} MiB ({m_pct}%)',
                      'acao': 'Reinicie o servidor ou reduza carga na máquina.'})

    # 8. Containers healthy
    if not conts:
        itens.append({'id': 'containers', 'titulo': 'Containers Docker', 'status': 'erro',
                      'detalhe': 'Nenhum container do projeto axon encontrado',
                      'acao': 'Inicie o Axon Servidor.'})
    else:
        ruins = [c['nome'] for c in conts if c['estado'] != 'running' or 'unhealthy' in c['status'].lower()]
        iniciando = [c['nome'] for c in conts if 'starting' in c['status'].lower()]
        if ruins:
            itens.append({'id': 'containers', 'titulo': 'Containers Docker', 'status': 'erro',
                          'detalhe': f'Containers com problema: {", ".join(ruins)}',
                          'acao': 'Veja os logs dos containers afetados e reinicie o servidor.'})
        elif iniciando:
            itens.append({'id': 'containers', 'titulo': 'Containers Docker', 'status': 'aviso',
                          'detalhe': f'Containers ainda iniciando: {", ".join(iniciando)}',
                          'acao': 'Aguarde alguns segundos e rode o diagnóstico novamente.'})
        else:
            itens.append({'id': 'containers', 'titulo': 'Containers Docker', 'status': 'ok',
                          'detalhe': f'{len(conts)} container(s) em execução e saudáveis', 'acao': ''})

    if any(i['status'] == 'erro' for i in itens):
        resumo = 'erro'
    elif any(i['status'] == 'aviso' for i in itens):
        resumo = 'aviso'
    else:
        resumo = 'ok'

    gerado_em = int(time.time())
    linhas_rel = [
        f'Axon Servidor Portátil — Relatório de Diagnóstico (resumo: {resumo.upper()})',
        f'Gerado em: {time.strftime("%Y-%m-%d %H:%M:%S UTC", time.gmtime(gerado_em))}',
        '',
    ]
    for it in itens:
        linhas_rel.append(f'[{it["status"].upper()}] {it["titulo"]}: {it["detalhe"]}')
        if it['acao']:
            linhas_rel.append(f'       Ação sugerida: {it["acao"]}')
    texto_anon = redige_segredos('\n'.join(linhas_rel))
    return {
        'geradoEm': gerado_em,
        'resumo': resumo,
        'itens': itens,
        'textoAnonimizado': texto_anon,
    }


def logs_servico(servico: str, linhas: int = 150) -> dict:
    if servico not in SERVICOS_LOGS_OK:
        raise ValueError(f'servico nao permitido: {servico}')
    linhas_ok = max(20, min(400, int(linhas)))
    r = subprocess.run(
        ['docker', 'logs', '--tail', str(linhas_ok), '--timestamps', servico],
        capture_output=True,
        text=True,
        timeout=15,
    )
    bruto = (r.stdout or '') + (r.stderr or '')
    return {
        'servico': servico,
        'linhas': linhas_ok,
        'ok': r.returncode == 0,
        'texto': redige_segredos(bruto)[-40000:],
    }


def transmissao() -> dict:
    status, resp = api_admin('GET', '/api/settings/streaming')
    if status != 200 or not isinstance(resp, dict):
        raise RuntimeError(f'o Axon nao respondeu a transmissao (HTTP {status})')
    maior = max([r for r in resp.get('allowedResolutions', []) if isinstance(r, int)] or [1080])
    kbps = resp.get('maxBitrateKbps', 0)
    perfil = next((p for p, (r, k) in PERFIS_TELA.items() if r == maior and k == kbps), '')
    return {'perfil': perfil, 'resolucao': maior, 'kbps': kbps}


def aplica_transmissao(perfil: str) -> dict:
    if perfil not in PERFIS_TELA:
        raise ValueError('perfil de transmissao invalido')
    res, kbps = PERFIS_TELA[perfil]
    status, resp = api_admin('PATCH', '/api/settings/streaming',
                             {'maxBitrateKbps': kbps, 'allowedResolutions': RESOLUCOES_ATE[res], 'maxResolution': res})
    if status >= 300:
        raise RuntimeError(f'o Axon recusou a mudanca (HTTP {status}): {resp}')
    grava_conf({'STREAM_MAX_RES': str(res), 'STREAM_MAX_KBPS': str(kbps)})
    # axon-start.sh compara com isto: assim ele nao reaplica o que ja vale.
    (RAIZ / '.stream-ok').write_text(f'{kbps}:{res}', encoding='utf-8')
    return {'perfil': perfil, 'resolucao': res, 'kbps': kbps}


class Painel(BaseHTTPRequestHandler):
    server_version = 'AxonPainel'
    sys_version = ''  # nao conta a versao do Python
    timeout = 20  # conexao parada nao segura uma thread para sempre

    def log_message(self, fmt, *args):  # silencioso: nada de senha em log
        return

    def end_headers(self):
        for k, v in CABECALHOS_SEGUROS.items():
            self.send_header(k, v)
        super().end_headers()

    def _json(self, codigo: int, dados) -> None:
        corpo = json.dumps(dados).encode('utf-8')
        self.send_response(codigo)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(corpo)))
        self.end_headers()
        self.wfile.write(corpo)

    def _host_ok(self) -> bool:
        return self.headers.get('Host', '') in _hosts_ok()

    def _autorizado(self) -> bool:
        agora = time.time()
        with _trava:
            if agora < _travado_ate[0]:
                return False
        esperado = le_env(SEGREDOS).get('PAINEL_TOKEN', '')
        recebido = self.headers.get('X-Painel-Token', '')[:200]
        if esperado and hmac.compare_digest(esperado.encode(), recebido.encode()):
            return True
        # So conta tentativa com chave enviada: outro site aberto no navegador
        # nao consegue mandar esse cabecalho (o preflight e recusado), entao nao
        # tem como travar o dono do lado de fora.
        if not recebido:
            return False
        with _trava:
            _falhas[:] = [t for t in _falhas if agora - t < FALHAS_JANELA] + [agora]
            if len(_falhas) >= FALHAS_MAX:
                _travado_ate[0] = agora + TRAVA_SEG
                _falhas.clear()
        return False

    def _negado(self):
        with _trava:
            travado = time.time() < _travado_ate[0]
        if travado:
            return self._json(429, {'erro': 'muitas tentativas com a chave errada; espere 5 minutos'})
        return self._json(401, {'erro': MSG_SEM_TOKEN})

    def _mesma_origem(self) -> bool:
        """Barra pedido de outro site (CSRF): o navegador manda Origin e
        Sec-Fetch-Site; so vale o proprio painel."""
        origem = self.headers.get('Origin')
        if origem is not None and origem not in _origens_ok():
            return False
        return self.headers.get('Sec-Fetch-Site', 'same-origin') in ('same-origin', 'none')

    def do_HEAD(self):
        self.send_response(405)
        self.send_header('Content-Length', '0')
        self.end_headers()

    do_PUT = do_DELETE = do_PATCH = do_OPTIONS = do_HEAD

    def _corpo(self) -> dict:
        try:
            n = int(self.headers.get('Content-Length') or 0)
        except ValueError as e:
            raise ValueError('pedido invalido') from e
        if n < 0 or n > 10_000:
            raise ValueError('pedido grande demais')
        dados = json.loads(self.rfile.read(n) or b'{}')
        if not isinstance(dados, dict):
            raise ValueError('pedido invalido')
        return dados

    def do_GET(self):
        if not self._host_ok():
            return self._json(403, {'erro': 'endereco nao permitido'})
        parsed = urllib.parse.urlsplit(self.path)
        caminho = parsed.path
        qs = urllib.parse.parse_qs(parsed.query, keep_blank_values=True)

        if caminho in ('/', '/index.html'):
            html = PAGINA.read_text(encoding='utf-8')
            corpo = html.encode('utf-8')
            self.send_response(200)
            self.send_header('Content-Type', 'text/html; charset=utf-8')
            self.send_header('Content-Security-Policy', csp_da_pagina(html))
            self.send_header('Content-Length', str(len(corpo)))
            self.end_headers()
            return self.wfile.write(corpo)
        if caminho == '/favicon.ico':
            self.send_response(204)
            self.end_headers()
            return None
        if not self._autorizado():
            return self._negado()
        try:
            if caminho == '/api/estado':
                return self._json(200, estado())
            if caminho == '/api/recursos':
                return self._json(200, recursos())
            if caminho == '/api/transmissao':
                try:
                    return self._json(200, transmissao())
                except RuntimeError as e:
                    return self._json(409, {'erro': redige_segredos(str(e))})
            if caminho == '/api/senhas':
                seg = le_env(SEGREDOS)
                return self._json(200, {'admin': seg.get('ADMIN_SENHA', ''), 'komodo': seg.get('KOMODO_ADMIN_SENHA', '')})
            if caminho == '/api/convites':
                try:
                    status, resp = api_admin('GET', '/api/admin/invites?status=active')
                except RuntimeError as e:
                    return self._json(409, {'erro': redige_segredos(str(e))})
                return self._json(status, resp)
            if caminho == '/api/usuarios':
                q = (qs.get('q') or [''])[0].strip()[:100]
                destino = '/api/admin/users?pageSize=50'
                if q:
                    destino += '&q=' + urllib.parse.quote(q, safe='')
                try:
                    status, resp = api_admin('GET', destino)
                except RuntimeError as e:
                    return self._json(409, {'erro': redige_segredos(str(e))})
                return self._json(status, resp)
            if caminho == '/api/backups':
                return self._json(200, {'backups': lista_backups()})
            if caminho == '/api/backups/baixar':
                ident = (qs.get('id') or [''])[0]
                try:
                    bk = valida_backup_id(ident)
                except ValueError as e:
                    return self._json(400, {'erro': str(e)})
                db_path = bk / 'backspace.db'
                if not db_path.is_file() or db_path.is_symlink() or db_path.resolve().parent != bk:
                    return self._json(404, {'erro': 'backup nao encontrado'})
                cabecalhos_enviados = False
                try:
                    with open(db_path, 'rb') as f:
                        tamanho = os.fstat(f.fileno()).st_size
                        self.send_response(200)
                        self.send_header('Content-Type', 'application/octet-stream')
                        self.send_header('Content-Disposition', f'attachment; filename="axon-backup-{bk.name}.db"')
                        self.send_header('Content-Length', str(tamanho))
                        self.end_headers()
                        cabecalhos_enviados = True
                        shutil.copyfileobj(f, self.wfile)
                    return None
                except OSError as e:
                    if cabecalhos_enviados:
                        sys.stderr.write(redige_segredos(f'erro ao enviar backup {bk.name}: {e}\n'))
                        self.close_connection = True
                        return None
                    return self._json(500, {'erro': redige_segredos(f'falha ao ler backup: {e}')})
            if caminho == '/api/diagnostico':
                return self._json(200, diagnostico())
            if caminho == '/api/logs':
                servico = (qs.get('servico') or [''])[0].strip()
                raw_linhas = (qs.get('linhas') or ['150'])[0].strip()
                try:
                    linhas = int(raw_linhas)
                except ValueError:
                    return self._json(400, {'erro': 'parametro linhas invalido'})
                try:
                    return self._json(200, logs_servico(servico, linhas))
                except ValueError as e:
                    return self._json(400, {'erro': str(e)})
            if caminho == '/api/atualizacao':
                refresh = (qs.get('refresh') or [''])[0].lower()
                forcar = refresh in ('1', 'true', 'sim')
                return self._json(200, checa_atualizacao(forcar=forcar))
            return self._json(404, {'erro': 'nao encontrado'})
        except (urllib.error.URLError, TimeoutError, ConnectionError):
            return self._json(503, {'erro': 'servidor Axon indisponivel no momento'})
        except (OSError, subprocess.SubprocessError) as e:
            return self._json(500, {'erro': redige_segredos(f'erro interno do painel: {e}')})

    def do_POST(self):
        if not self._host_ok() or not self._mesma_origem():
            return self._json(403, {'erro': 'endereco nao permitido'})
        if not self._autorizado():
            return self._negado()
        if 'application/json' not in self.headers.get('Content-Type', ''):
            return self._json(415, {'erro': 'use JSON'})
        caminho = urllib.parse.urlsplit(self.path).path
        try:
            corpo = self._corpo()
            return self._acao(caminho, corpo)
        except CredenciaisInvalidasError as e:
            return self._json(401, {'erro': redige_segredos(str(e))})
        except PermissionError as e:
            return self._json(403, {'erro': redige_segredos(str(e))})
        except (ValueError, RuntimeError) as e:
            return self._json(400, {'erro': redige_segredos(str(e))})
        except (urllib.error.URLError, TimeoutError, ConnectionError):
            return self._json(503, {'erro': 'servidor Axon indisponivel no momento'})
        except (OSError, subprocess.SubprocessError) as e:
            return self._json(500, {'erro': redige_segredos(f'erro interno do painel: {e}')})

    def _acao(self, caminho: str, corpo: dict):
        if caminho == '/api/admin/reconectar':
            usuario = corpo.get('usuario')
            if usuario is not None and not isinstance(usuario, str):
                raise ValueError('usuario invalido')
            senha = corpo.get('senha')
            if not isinstance(senha, str):
                raise ValueError('senha obrigatoria')
            return self._json(200, reconectar_admin(usuario, senha))

        if caminho == '/api/config':
            mudancas: dict[str, str] = {}
            for k, raw in corpo.items():
                if k not in CONF_EDITAVEL:
                    raise ValueError(f'opcao desconhecida: {k}')
                if raw is None:
                    # Nunca sobrescreve segredo/opcao quando valor e null/omitido.
                    continue
                if isinstance(raw, bool):
                    if k not in CONF_BOOL:
                        raise ValueError(f'valor invalido para {k}')
                    v = 'sim' if raw else 'nao'
                else:
                    v = str(raw).strip()
                if _CONF_PROIBIDO_RE.search(v):
                    raise ValueError(f'valor invalido para {k}')
                if k == 'DOMINIO' and v:
                    v = re.sub(r'^https?://', '', v).split('/')[0].strip()
                if not CONF_EDITAVEL[k](v):
                    raise ValueError(f'valor invalido para {k}')
                mudancas[k] = v
            if not mudancas:
                raise ValueError('nada para mudar')
            antes = le_conf()

            ao_vivo: dict = {}
            if 'NOME_SERVIDOR' in mudancas:
                ao_vivo['instanceName'] = mudancas['NOME_SERVIDOR']
            if 'CADASTRO_ABERTO' in mudancas:
                ao_vivo['registrationOpen'] = mudancas['CADASTRO_ABERTO'] == 'sim'
            if 'MAX_UPLOAD_MB' in mudancas:
                ao_vivo['maxUploadSizeMb'] = int(mudancas['MAX_UPLOAD_MB'])
            if ao_vivo:
                status, resp = api_admin('PATCH', '/api/settings/instance', ao_vivo)
                if status >= 300:
                    raise RuntimeError(_msg_erro_axon(resp, status, 'o Axon recusou a mudanca'))
                with _trava:
                    _stats_cache.update(dados=None, quando=0.0)

            grava_conf(mudancas)

            if 'AUTO_UPDATE_CHECK' in mudancas:
                with _trava:
                    _atualizacao_cache.update(dados=None, quando=0.0)

            padroes_infra = {
                'LINK_PUBLICO': 'sim',
                'KOMODO': 'nao',
            }
            mudou_infra = any(
                k in CONF_INFRA and mudancas[k] != antes.get(k, padroes_infra.get(k, ''))
                for k in mudancas
            )
            reiniciando = False
            if mudou_infra:
                reiniciando = roda_tarefa('Aplicando configuracao', religar())
                if not reiniciando:
                    return self._json(409, {
                        'ok': True,
                        'salvo': True,
                        'reiniciando': False,
                        'reinicioPendente': True,
                        'erro': 'configuracoes salvas, mas ja tem uma acao rodando; reinicie o servidor quando terminar para aplicar',
                    })
            return self._json(200, {'ok': True, 'reiniciando': reiniciando})

        if caminho == '/api/usuario/reset-senha':
            ident = str(corpo.get('id', '')).strip()
            if not _SNOWFLAKE_ID_RE.fullmatch(ident):
                raise ValueError('id de usuario invalido')
            status, resp = api_admin('POST', f'/api/admin/users/{ident}/reset-password', {})
            if status >= 300:
                return self._json(status, {'erro': _msg_erro_axon(resp, status)})
            return self._json(200, resp)

        if caminho == '/api/usuario/cargo':
            ident = str(corpo.get('id', '')).strip()
            if not _SNOWFLAKE_ID_RE.fullmatch(ident):
                raise ValueError('id de usuario invalido')
            is_admin = corpo.get('isAdmin')
            if not isinstance(is_admin, bool):
                raise ValueError('isAdmin deve ser booleano')
            status, resp = api_admin('PATCH', f'/api/admin/users/{ident}/role', {'isAdmin': is_admin})
            if status >= 300:
                return self._json(status, {'erro': _msg_erro_axon(resp, status)})
            return self._json(200, resp)

        if caminho == '/api/usuario/remover':
            ident = str(corpo.get('id', '')).strip()
            if not _SNOWFLAKE_ID_RE.fullmatch(ident):
                raise ValueError('id de usuario invalido')
            meu_id = admin_user_id_atual()
            if meu_id and ident == meu_id:
                raise ValueError('voce nao pode remover a propria conta de administrador')
            status, resp = api_admin('DELETE', f'/api/admin/users/{ident}')
            if status >= 300:
                return self._json(status, {'erro': _msg_erro_axon(resp, status)})
            with _trava:
                _stats_cache.update(dados=None, quando=0.0)
            return self._json(200, {'ok': True})

        if caminho == '/api/backups/criar':
            with _trava:
                if _tarefa['rodando']:
                    return self._json(409, {'erro': 'ja tem uma acao rodando; espere terminar'})
                _tarefa['rodando'] = True
                nome_anterior = _tarefa['nome']
                _tarefa['nome'] = 'Criando backup SQLite'
            try:
                item = cria_backup_sqlite('manual', manter_max=BACKUPS_MANTER_MAX)
            finally:
                with _trava:
                    _tarefa['rodando'] = False
                    _tarefa['nome'] = nome_anterior
            return self._json(201, {**item, 'ok': True, 'backup': item})

        if caminho == '/api/backups/restaurar':
            if corpo.get('confirmar') is not True:
                raise ValueError('confirmacao obrigatoria para restaurar backup')
            ident = str(corpo.get('id', '')).strip()
            res = inicia_restauracao_backup(ident)
            return self._json(202, res)

        if caminho == '/api/desligar':
            if corpo.get('confirmar') is not True:
                raise ValueError('confirmacao obrigatoria para desligar o servidor')
            cmd = [
                'docker', 'compose',
                '--env-file', str(RAIZ / 'compose.env'),
                '-f', str(RAIZ / 'compose.yaml'),
                'stop',
            ]
            if not roda_tarefa('Desligando o servidor', cmd):
                raise RuntimeError('ja tem uma acao rodando; espere terminar')
            return self._json(202, {'ok': True})

        if caminho == '/api/link/novo':
            if not le_conf().get('LINK_PUBLICO', 'sim').lower() == 'sim':
                raise ValueError('o link publico esta desligado')
            pkg = pacote()
            if not pkg:
                raise RuntimeError('pasta do pacote desconhecida; abra o Axon Servidor de novo')
            comando = [
                'bash', '-c',
                'docker rm -f axon-link >/dev/null 2>&1 || true; exec bash "$1/axon-start.sh" "$2"',
                '_', str(RAIZ), str(pkg),
            ]
            if not roda_tarefa('Gerando link novo', comando):
                raise RuntimeError('ja tem uma acao rodando; espere terminar')
            return self._json(202, {'ok': True})

        if caminho == '/api/reiniciar':
            pkg = pacote()
            if not pkg:
                raise RuntimeError('pasta do pacote desconhecida; abra o Axon Servidor de novo')
            # Reinicia app, proxy e voz (os dados ficam), depois confere tudo de novo.
            comando = ['bash', '-c',
                       'cd "$1" && docker restart axon axon-caddy >/dev/null '
                       '&& { docker restart axon-livekit axon-livekit-ponte >/dev/null 2>&1; true; } '
                       '&& exec bash "$1/axon-start.sh" "$2"', '_', str(RAIZ), str(pkg)]
            if not roda_tarefa('Reiniciando o servidor', comando):
                raise RuntimeError('ja tem uma acao rodando; espere terminar')
            return self._json(202, {'ok': True})

        if caminho == '/api/convite':
            nome = str(corpo.get('nome') or 'Convite do painel').strip()[:60] or 'Convite do painel'
            usos_raw = corpo.get('usos')
            if usos_raw in (None, '', 0, '0'):
                usos = None
            else:
                try:
                    usos = int(usos_raw)
                except (TypeError, ValueError) as e:
                    raise ValueError('limite de usos invalido') from e
                if usos < 1 or usos > 10_000:
                    raise ValueError('limite de usos invalido')
            dias_raw = corpo.get('dias')
            if dias_raw in (None, '', 0, '0'):
                expira = None
            else:
                try:
                    dias = int(dias_raw)
                except (TypeError, ValueError) as e:
                    raise ValueError('validade em dias invalida') from e
                if dias < 1 or dias > 3650:
                    raise ValueError('validade em dias invalida')
                expira = int((time.time() + dias * 86400) * 1000)
            visitante = bool(corpo.get('visitante'))
            status, resp = api_admin(
                'POST',
                '/api/admin/invites',
                {'name': nome, 'maxUses': usos, 'expiresAt': expira, 'allowGuest': visitante},
            )
            if status != 201 or not isinstance(resp, dict):
                raise RuntimeError(_msg_erro_axon(resp, status, 'o Axon recusou o convite'))
            base = link_publico() or f'http://localhost:{porta_axon()}'
            return self._json(201, {'link': f"{base}/register?invite={resp.get('token', '')}", 'convite': resp})

        if caminho == '/api/convite/revogar':
            ident = str(corpo.get('id', '')).strip()
            if not _SNOWFLAKE_ID_RE.fullmatch(ident):
                raise ValueError('convite invalido')
            status, resp = api_admin('POST', f'/api/admin/invites/{ident}/revoke', {})
            if status >= 300:
                raise RuntimeError(_msg_erro_axon(resp, status))
            return self._json(200, {'ok': True})

        if caminho == '/api/transmissao':
            return self._json(200, aplica_transmissao(str(corpo.get('perfil', ''))))

        if caminho == '/api/atualizacao/aplicar':
            script = RAIZ / 'axon-update.sh'
            if not script.is_file():
                raise RuntimeError('axon-update.sh nao encontrado nesta instalacao')
            args = ['bash', str(script), 'apply']
            if corpo.get('forcar') is True:
                args.append('--force')
            with _trava:
                _atualizacao_cache.update(dados=None, quando=0.0)
            if not roda_tarefa('Atualizando o Axon Servidor', args):
                raise RuntimeError('ja tem uma acao rodando; espere terminar')
            return self._json(202, {'ok': True})

        return self._json(404, {'erro': 'nao encontrado'})


def main() -> None:
    servidor = ThreadingHTTPServer((BIND, PORTA), Painel)
    threading.Thread(target=vigia_link, daemon=True).start()
    threading.Thread(target=vigia_recursos, daemon=True).start()
    servidor.daemon_threads = True
    servidor.serve_forever()


if __name__ == '__main__':
    main()
