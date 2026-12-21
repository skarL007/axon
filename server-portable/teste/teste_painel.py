#!/usr/bin/env python3
"""Suite de testes do backend do Painel Admin v2 (painel.py).

Roda 100% offline com stdlib Python 3 (`python3 -m unittest`), usando servidor
HTTP real em porta efemera, SQLite real e fakes controlados para o Axon API,
LiveKit Twirp e Docker CLI.
"""
import base64
import hashlib
import hmac
import http.client
import json
import os
import sqlite3
import stat
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest import mock

PAINEL_DIR = Path(__file__).resolve().parents[1] / 'distro' / 'rootfs' / 'opt' / 'axon' / 'painel'
sys.path.insert(0, str(PAINEL_DIR))
import painel  # noqa: E402


TOKEN_TESTE = 'tok_painel_super_secreto_1234567890'
SENHA_ADMIN_INICIAL = 'SenhaAdminInicial!99'
TUNNEL_SECRET_TESTE = 'eyJhIjoiY2ZfdGVzdF90b2tlbl9zZWNyZXRfMTIzNDU2In0='
LK_CLOUD_KEY_TESTE = 'APIcloudkey12345'
LK_CLOUD_SECRET_TESTE = 'CloudSecretSuperLongo987654321'
LK_LOCAL_KEY_TESTE = 'APIlocal123456'
LK_LOCAL_SECRET_TESTE = 'LocalSecretSuperLongo123456789'


class _FakeUpstreamState:
    def __init__(self):
        self.reset()

    def reset(self):
        self.admin_password = SENHA_ADMIN_INICIAL
        self.admin_username = 'dono'
        self.admin_id = '1001'
        self.admin_token = 'jwt-admin-valido-1'
        self.non_admin_user = 'convidado'
        self.non_admin_pass = 'SenhaConvidado1!'
        self.non_admin_token = 'jwt-comum-1'
        self.online = True
        self.health_ok = True
        self.max_upload_mb = 90
        self.instance_name = 'Axon Teste'
        self.registration_open = False
        self.users = [
            {'id': '1001', 'username': 'dono', 'displayName': 'Dono', 'isAdmin': True},
            {'id': '1002', 'username': 'ana', 'displayName': 'Ana Silva', 'isAdmin': False},
        ]
        self.invites = [
            {'id': '2001', 'name': 'Amigos', 'token': 'inv-abc', 'maxUses': 5, 'uses': 1},
        ]
        self.requests: list[tuple[str, str, dict | None, str | None]] = []
        self.lk_rooms = [
            {'name': 'sala-geral', 'num_participants': 3},
            {'name': 'sala-vazia', 'num_participants': 0},
        ]
        self.lk_last_auth: str | None = None
        self.lk_online = True


def _cria_fake_server(state: _FakeUpstreamState) -> ThreadingHTTPServer:
    class FakeHandler(BaseHTTPRequestHandler):
        def log_message(self, fmt, *args):
            return

        def _send(self, code: int, data):
            body = json.dumps(data).encode('utf-8')
            self.send_response(code)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def _read_json(self):
            n = int(self.headers.get('Content-Length') or 0)
            if n <= 0:
                return None
            return json.loads(self.rfile.read(n).decode('utf-8'))

        def _is_admin(self) -> bool:
            return self.headers.get('Authorization') == f'Bearer {state.admin_token}'

        def do_GET(self):
            auth = self.headers.get('Authorization')
            state.requests.append(('GET', self.path, None, auth))
            if self.path == '/api/health':
                return self._send(200 if state.health_ok else 503, {'ok': state.health_ok})
            if not state.online:
                return self._send(503, {'error': 'offline'})
            if self.path == '/api/instance/info':
                return self._send(200, {
                    'name': state.instance_name,
                    'version': '1.8.3',
                    'commit': 'abcdef1234',
                    'registrationOpen': state.registration_open,
                })
            if self.path == '/api/settings/instance':
                if not self._is_admin():
                    return self._send(403, {'error': 'admin required'})
                return self._send(200, {
                    'instanceName': state.instance_name,
                    'registrationOpen': state.registration_open,
                    'maxUploadSizeMb': state.max_upload_mb,
                })
            if self.path == '/api/auth/me':
                if self._is_admin():
                    return self._send(200, {'user': {'id': state.admin_id, 'username': state.admin_username}})
                return self._send(401, {'error': 'unauthorized'})
            if self.path.startswith('/api/admin/users'):
                if not self._is_admin():
                    return self._send(401, {'error': 'unauthorized'})
                return self._send(200, {'users': state.users, 'total': len(state.users), 'page': 1, 'pageSize': 50})
            if self.path == '/api/admin/storage/stats':
                if not self._is_admin():
                    return self._send(401, {'error': 'unauthorized'})
                return self._send(200, {'totalSize': 12345678, 'totalFiles': 42})
            if self.path.startswith('/api/admin/invites'):
                if not self._is_admin():
                    return self._send(401, {'error': 'unauthorized'})
                return self._send(200, state.invites)
            return self._send(404, {'error': 'not found'})

        def do_POST(self):
            auth = self.headers.get('Authorization')
            body = self._read_json()
            state.requests.append(('POST', self.path, body, auth))
            if self.path == '/twirp/livekit.RoomService/ListRooms':
                state.lk_last_auth = auth
                if not state.lk_online:
                    return self._send(503, {'msg': 'unavailable'})
                return self._send(200, {'rooms': state.lk_rooms})
            if self.path == '/api/auth/login':
                u = (body or {}).get('username')
                p = (body or {}).get('password')
                if u == state.admin_username and p == state.admin_password:
                    return self._send(200, {
                        'token': state.admin_token,
                        'user': {'id': state.admin_id, 'username': state.admin_username, 'isAdmin': True},
                    })
                if u == state.non_admin_user and p == state.non_admin_pass:
                    return self._send(200, {
                        'token': state.non_admin_token,
                        'user': {'id': '1009', 'username': state.non_admin_user, 'isAdmin': False},
                    })
                return self._send(401, {'error': 'invalid credentials'})
            if self.path.startswith('/api/admin/users/') and self.path.endswith('/reset-password'):
                if not self._is_admin():
                    return self._send(401, {'error': 'unauthorized'})
                return self._send(200, {'temporaryPassword': 'TempPass#2026'})
            if self.path == '/api/admin/invites':
                if not self._is_admin():
                    return self._send(401, {'error': 'unauthorized'})
                return self._send(201, {'id': '2002', 'token': 'tok-convite-novo', 'name': (body or {}).get('name', '')})
            if self.path.startswith('/api/admin/invites/') and self.path.endswith('/revoke'):
                if not self._is_admin():
                    return self._send(401, {'error': 'unauthorized'})
                return self._send(200, {'ok': True})
            return self._send(404, {'error': 'not found'})

        def do_PATCH(self):
            auth = self.headers.get('Authorization')
            body = self._read_json()
            state.requests.append(('PATCH', self.path, body, auth))
            if not self._is_admin():
                return self._send(401, {'error': 'unauthorized'})
            if self.path == '/api/settings/instance':
                if 'instanceName' in (body or {}):
                    state.instance_name = body['instanceName']
                if 'registrationOpen' in (body or {}):
                    state.registration_open = bool(body['registrationOpen'])
                if 'maxUploadSizeMb' in (body or {}):
                    state.max_upload_mb = int(body['maxUploadSizeMb'])
                return self._send(200, {'ok': True})
            if self.path.startswith('/api/admin/users/') and self.path.endswith('/role'):
                return self._send(200, {'id': '1002', 'isAdmin': bool((body or {}).get('isAdmin'))})
            return self._send(404, {'error': 'not found'})

        def do_DELETE(self):
            auth = self.headers.get('Authorization')
            state.requests.append(('DELETE', self.path, None, auth))
            if not self._is_admin():
                return self._send(401, {'error': 'unauthorized'})
            if self.path.startswith('/api/admin/users/'):
                return self._send(200, {'ok': True})
            return self._send(404, {'error': 'not found'})

    srv = ThreadingHTTPServer(('127.0.0.1', 0), FakeHandler)
    srv.daemon_threads = True
    threading.Thread(target=srv.serve_forever, kwargs={'poll_interval': 0.05}, daemon=True).start()
    return srv


def _cria_sqlite_valido(caminho: Path, linhas: int = 3) -> None:
    caminho.parent.mkdir(parents=True, exist_ok=True)
    con = sqlite3.connect(str(caminho))
    try:
        con.execute('PRAGMA journal_mode=WAL;')
        con.execute('CREATE TABLE IF NOT EXISTS itens (id INTEGER PRIMARY KEY, nome TEXT);')
        for i in range(linhas):
            con.execute('INSERT INTO itens (nome) VALUES (?);', (f'item-{i}',))
        con.commit()
    finally:
        con.close()


class PainelTestBase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.raiz = Path(self.tmp.name) / 'opt_axon'
        self.pkg = Path(self.tmp.name) / 'pkg'
        self.raiz.mkdir(parents=True)
        self.pkg.mkdir(parents=True)
        (self.raiz / '.pacote').write_text(str(self.pkg) + '\n', encoding='utf-8')
        (self.raiz / '.admin-ok').write_text('dono\n', encoding='utf-8')
        (self.raiz / 'segredos.env').write_text(
            f'PAINEL_TOKEN={TOKEN_TESTE}\n'
            f'ADMIN_SENHA={SENHA_ADMIN_INICIAL}\n'
            f'LIVEKIT_LOCAL_KEY={LK_LOCAL_KEY_TESTE}\n'
            f'LIVEKIT_LOCAL_SECRET={LK_LOCAL_SECRET_TESTE}\n'
            'JWT_SECRET=jwt_segredo_super_longo_abc123\n'
            'KOMODO_ADMIN_SENHA=KomodoPass9999\n',
            encoding='utf-8',
        )
        os.chmod(self.raiz / 'segredos.env', 0o600)
        (self.pkg / 'axon.conf').write_text(
            '# Configuracao de teste\n'
            'NOME_SERVIDOR=Axon Teste\n'
            'CADASTRO_ABERTO=nao\n'
            'LINK_PUBLICO=sim\n'
            'MAX_UPLOAD_MB=90\n'
            'KOMODO=nao\n'
            'AUTO_UPDATE_CHECK=sim\n'
            'DOMINIO=\n'
            'CLOUDFLARE_TUNNEL_TOKEN=\n'
            'LIVEKIT_CLOUD_URL=\n'
            'LIVEKIT_CLOUD_KEY=\n'
            'LIVEKIT_CLOUD_SECRET=\n',
            encoding='utf-8',
        )
        self.html_path = Path(self.tmp.name) / 'index.html'
        self.html_path.write_text(
            '<!doctype html><html><head><style>body{color:#fff}</style></head>'
            '<body><script>console.log("ok")</script></body></html>',
            encoding='utf-8',
        )

        self.upstream_state = _FakeUpstreamState()
        self.upstream = _cria_fake_server(self.upstream_state)
        self.upstream_port = self.upstream.server_address[1]
        (self.raiz / 'compose.env').write_text(
            f'AXON_PORTA={self.upstream_port}\n'
            'AXON_DADOS=./data\n'
            'COMPOSE_PROFILES=voz-local,link\n',
            encoding='utf-8',
        )

        self.painel_srv = ThreadingHTTPServer(('127.0.0.1', 0), painel.Painel)
        self.painel_srv.daemon_threads = True
        self.painel_port = self.painel_srv.server_address[1]
        threading.Thread(target=self.painel_srv.serve_forever, kwargs={'poll_interval': 0.05}, daemon=True).start()

        self._orig = {
            'RAIZ': painel.RAIZ,
            'SEGREDOS': painel.SEGREDOS,
            'PAGINA': painel.PAGINA,
            'PORTA': painel.PORTA,
            'HOST_LOCAL': painel.HOST_LOCAL,
        }
        painel.RAIZ = self.raiz
        painel.SEGREDOS = self.raiz / 'segredos.env'
        painel.PAGINA = self.html_path
        painel.PORTA = self.painel_port
        painel.HOST_LOCAL = '127.0.0.1'

        # Reset mutable module state between tests
        with painel._trava:
            painel._falhas.clear()
            painel._travado_ate[0] = 0.0
            painel._tarefa.clear()
            painel._tarefa.update(painel._nova_tarefa_vazia())
            painel._token_cache.update(token='', quando=0.0, user_id='')
            painel._admin_auth_erro[0] = False
            painel._stats_cache.update(dados=None, quando=0.0)
            painel._atualizacao_cache.update(dados=None, quando=0.0)
            painel._cpu_prev[0] = None
            painel._historico_recursos.clear()
            painel._backup_check_cache.clear()

    def tearDown(self):
        self.painel_srv.shutdown()
        self.painel_srv.server_close()
        self.upstream.shutdown()
        self.upstream.server_close()
        for k, v in self._orig.items():
            setattr(painel, k, v)
        self.tmp.cleanup()

    def req(self, method: str, path: str, body=None, token: str | None = TOKEN_TESTE,
            host: str | None = None, origin: str | None = None,
            sec_fetch_site: str | None = 'same-origin',
            content_type: str | None = 'application/json') -> tuple[int, dict, bytes]:
        conn = http.client.HTTPConnection('127.0.0.1', self.painel_port, timeout=10)
        headers = {'Host': host if host is not None else f'127.0.0.1:{self.painel_port}'}
        if token is not None:
            headers['X-Painel-Token'] = token
        if origin is not None:
            headers['Origin'] = origin
        if sec_fetch_site is not None:
            headers['Sec-Fetch-Site'] = sec_fetch_site
        payload = None
        if body is not None:
            if content_type:
                headers['Content-Type'] = content_type
            payload = body if isinstance(body, (bytes, str)) else json.dumps(body).encode('utf-8')
        elif method == 'POST' and content_type:
            headers['Content-Type'] = content_type
        conn.request(method, path, body=payload, headers=headers)
        resp = conn.getresponse()
        raw = resp.read()
        hdrs = {k.lower(): v for k, v in resp.getheaders()}
        conn.close()
        return resp.status, hdrs, raw


class TestSegurancaAuthECSP(PainelTestBase):
    def test_host_binding_respeita_porta_e_barra_rebinding(self):
        code, _, _ = self.req('GET', '/api/estado', host='evil.example:8095')
        self.assertEqual(code, 403)
        code_wrong_port, _, _ = self.req('GET', '/api/estado', host='127.0.0.1:9999')
        self.assertEqual(code_wrong_port, 403)
        with mock.patch.object(painel, 'containers', return_value=[]):
            code_ok, _, _ = self.req('GET', '/api/estado', host=f'localhost:{self.painel_port}')
            self.assertEqual(code_ok, 200)

    def test_token_auth_e_trava_20_falhas(self):
        # Ausencia de token retorna 401 mas NAO conta para trava
        for _ in range(25):
            code, _, _ = self.req('GET', '/api/senhas', token=None)
            self.assertEqual(code, 401)
        code_ok, _, _ = self.req('GET', '/api/senhas', token=TOKEN_TESTE)
        self.assertEqual(code_ok, 200)

        # 20 tentativas com token errado ativam trava (429) mesmo para token valido
        for i in range(20):
            code, _, _ = self.req('GET', '/api/senhas', token=f'errado-{i}')
            self.assertEqual(code, 401 if i < 19 else 429)
        code_locked, _, _ = self.req('GET', '/api/senhas', token=TOKEN_TESTE)
        self.assertEqual(code_locked, 429)

    def test_csrf_origin_e_sec_fetch_site(self):
        code_origin, _, _ = self.req('POST', '/api/desligar', {'confirmar': True}, origin='https://evil.example')
        self.assertEqual(code_origin, 403)
        code_sfs, _, _ = self.req('POST', '/api/desligar', {'confirmar': True}, sec_fetch_site='cross-site')
        self.assertEqual(code_sfs, 403)
        code_ct, _, _ = self.req('POST', '/api/desligar', '{"confirmar":true}', content_type='text/plain')
        self.assertEqual(code_ct, 415)

    def test_csp_strict_sha256_sem_unsafe_inline(self):
        code, hdrs, _ = self.req('GET', '/', token=None)
        self.assertEqual(code, 200)
        csp = hdrs['content-security-policy']
        self.assertNotIn('unsafe-inline', csp)
        self.assertIn("default-src 'none'", csp)
        self.assertIn("img-src 'self' data:", csp)
        self.assertIn("script-src 'sha256-", csp)
        self.assertIn("style-src 'sha256-", csp)
        # CRLF e LF devem produzir exatamente o mesmo CSP hash
        lf_html = self.html_path.read_text(encoding='utf-8')
        crlf_html = lf_html.replace('\n', '\r\n')
        self.assertEqual(painel.csp_da_pagina(lf_html), painel.csp_da_pagina(crlf_html))


class TestLiveKitTwirp(PainelTestBase):
    def test_jwt_hs256_assinatura_e_claims(self):
        tok = painel.gera_jwt_livekit('APIabc', 'segredo-hmac', ttl_seg=60, agora=1_700_000_000)
        partes = tok.split('.')
        self.assertEqual(len(partes), 3)
        pad = lambda s: s + '=' * (-len(s) % 4)
        header = json.loads(base64.urlsafe_b64decode(pad(partes[0])).decode('utf-8'))
        payload = json.loads(base64.urlsafe_b64decode(pad(partes[1])).decode('utf-8'))
        self.assertEqual(header, {'alg': 'HS256', 'typ': 'JWT'})
        self.assertEqual(payload['iss'], 'APIabc')
        self.assertEqual(payload['nbf'], 1_699_999_995)
        self.assertEqual(payload['exp'], 1_700_000_060)
        self.assertEqual(payload['video'], {'roomList': True})
        assinatura_esperada = base64.urlsafe_b64encode(
            hmac.new(b'segredo-hmac', f'{partes[0]}.{partes[1]}'.encode('ascii'), hashlib.sha256).digest()
        ).rstrip(b'=').decode('ascii')
        self.assertEqual(partes[2], assinatura_esperada)

    def test_consulta_twirp_e_url_ponte_e_failsafe(self):
        with mock.patch.dict(os.environ, {'AXON_VOZ_REDE': 'ponte'}):
            self.assertEqual(painel._livekit_twirp_url(), 'http://livekit-ponte:7890/twirp/livekit.RoomService/ListRooms')
        with mock.patch.dict(os.environ, {'AXON_VOZ_REDE': 'host'}):
            self.assertEqual(painel._livekit_twirp_url(), 'http://127.0.0.1:7890/twirp/livekit.RoomService/ListRooms')

        twirp_url = f'http://127.0.0.1:{self.upstream_port}/twirp/livekit.RoomService/ListRooms'
        with mock.patch.object(painel, '_livekit_twirp_url', return_value=twirp_url):
            ok, salas = painel.consulta_livekit_salas(timeout=2.0)
            self.assertTrue(ok)
            self.assertEqual(salas, [{'nome': 'sala-geral', 'participantes': 3}])
            self.assertTrue((self.upstream_state.lk_last_auth or '').startswith('Bearer '))

            # Falha no LiveKit -> fail-safe sem excecao
            self.upstream_state.lk_online = False
            ok2, salas2 = painel.consulta_livekit_salas(timeout=2.0)
            self.assertFalse(ok2)
            self.assertEqual(salas2, [])

        # Com LIVEKIT_CLOUD_URL configurado, nao consulta local
        painel.grava_conf({'LIVEKIT_CLOUD_URL': 'wss://demo.livekit.cloud'})
        with mock.patch.object(painel, '_livekit_twirp_url', return_value=twirp_url):
            ok3, salas3 = painel.consulta_livekit_salas(timeout=2.0)
            self.assertFalse(ok3)
            self.assertEqual(salas3, [])


class TestRecursosECpu(PainelTestBase):
    def test_proc_stat_delta_e_historico_ring_buffer(self):
        stat_arq = Path(self.tmp.name) / 'proc_stat'
        stat_arq.write_text('cpu  100 0 100 700 100 0 0 0\ncpu0 50 0 50 350 50 0 0 0\n', encoding='utf-8')
        self.assertEqual(painel.le_proc_stat(stat_arq), (1000, 800))

        # Delta exato: total +1000, idle +750 => 25.0% de CPU
        with mock.patch.object(painel, 'le_proc_stat', side_effect=[(1000, 800), (2000, 1550)]):
            with mock.patch.object(painel.time, 'sleep', return_value=None):
                pct = painel.calcula_cpu_pct()
        self.assertEqual(pct, 25.0)

        # Fallback gracioso quando /proc/stat indisponivel
        with mock.patch.object(painel, 'le_proc_stat', return_value=None):
            self.assertEqual(painel.calcula_cpu_pct(carga_fallback=1.0, cpus=4), 25.0)

        # Ring buffer limitado a 60 pontos
        with mock.patch.object(painel, 'calcula_cpu_pct', return_value=12.5), \
             mock.patch.object(painel, 'consulta_livekit_salas', return_value=(True, [{'nome': 'r1', 'participantes': 2}])), \
             mock.patch.object(painel, 'docker', return_value='axon\t5.5%\t200MiB / 1.5GiB\n'):
            for _ in range(65):
                painel.coleta_ponto_recursos()
            code, _, raw = self.req('GET', '/api/recursos')
            self.assertEqual(code, 200)
            dados = json.loads(raw)
            self.assertEqual(dados['cpuPct'], 12.5)
            self.assertEqual(len(dados['historico']), 60)
            self.assertEqual(dados['historico'][-1]['emChamada'], 2)
            self.assertEqual(dados['containers'][0]['nome'], 'axon')


class TestEstadoETarefas(PainelTestBase):
    def test_estado_campos_novos_sem_vazar_segredos_e_admin_auth_erro(self):
        painel.grava_conf({
            'DOMINIO': 'chat.exemplo.com',
            'CLOUDFLARE_TUNNEL_TOKEN': TUNNEL_SECRET_TESTE,
            'LIVEKIT_CLOUD_URL': 'wss://voz.livekit.cloud',
            'LIVEKIT_CLOUD_KEY': LK_CLOUD_KEY_TESTE,
            'LIVEKIT_CLOUD_SECRET': LK_CLOUD_SECRET_TESTE,
        })
        with mock.patch.object(painel, 'containers', return_value=[]):
            code, _, raw = self.req('GET', '/api/estado')
        self.assertEqual(code, 200)
        texto_raw = raw.decode('utf-8')
        for segredo in (
            TOKEN_TESTE,
            SENHA_ADMIN_INICIAL,
            TUNNEL_SECRET_TESTE,
            LK_CLOUD_KEY_TESTE,
            LK_CLOUD_SECRET_TESTE,
            LK_LOCAL_SECRET_TESTE,
            'jwt_segredo_super_longo_abc123',
        ):
            self.assertNotIn(segredo, texto_raw)

        d = json.loads(raw)
        self.assertEqual(d['portaAxon'], self.upstream_port)
        self.assertEqual(d['portaPainel'], self.painel_port)
        self.assertFalse(d['adminAuthErro'])
        self.assertEqual(d['maxUploadMb'], 90)
        self.assertTrue(d['autoUpdateCheck'])
        self.assertEqual(d['dominio'], 'chat.exemplo.com')
        self.assertTrue(d['temTunnelToken'])
        self.assertEqual(d['livekitCloudUrl'], 'wss://voz.livekit.cloud')
        self.assertTrue(d['temLivekitCloudKey'])
        self.assertTrue(d['temLivekitCloudSecret'])
        self.assertEqual(d['atividade']['totalUsuarios'], 2)
        self.assertEqual(d['atividade']['storageBytes'], 12345678)
        self.assertIn('etapaAtual', d['tarefa'])
        self.assertIn('totalEtapas', d['tarefa'])
        self.assertIn('labelEtapa', d['tarefa'])
        self.assertIsNone(d['ultimoBackup'])

        # Simula dono trocando senha no app: /api/estado NAO quebra e sinaliza adminAuthErro=True
        self.upstream_state.admin_password = 'OutraSenhaNova!2026'
        with painel._trava:
            painel._token_cache.update(token='', quando=0.0, user_id='')
            painel._stats_cache.update(dados=None, quando=0.0)
        with mock.patch.object(painel, 'containers', return_value=[]):
            code2, _, raw2 = self.req('GET', '/api/estado')
        self.assertEqual(code2, 200)
        d2 = json.loads(raw2)
        self.assertTrue(d2['adminAuthErro'])
        self.assertTrue(d2['online'])
        self.assertIsNone(d2['atividade']['totalUsuarios'])

    def test_parse_etapas_e_redacao_em_tarefa(self):
        self.assertEqual(painel._parse_linha_etapa('ETAPA=3/8:Baixando pacote\n'), (3, 8, 'Baixando pacote'))
        self.assertEqual(painel._parse_linha_etapa('-> Passo 5/8: Criando rollback\n'), (5, 8, 'Criando rollback'))
        self.assertEqual(painel._parse_linha_etapa('-> Passo 2: Checando disco'), (2, 8, 'Checando disco'))

        painel._registra_linha_tarefa('PAINEL=http://127.0.0.1:8095/#t=segredo\n')
        painel._registra_linha_tarefa('ETAPA=3/8:Baixando pacote\n')
        painel._registra_linha_tarefa(f'Authorization: Bearer {TOKEN_TESTE}\n')
        with painel._trava:
            t = dict(painel._tarefa)
        self.assertEqual(t['etapaAtual'], 3)
        self.assertEqual(t['totalEtapas'], 8)
        self.assertEqual(t['labelEtapa'], 'Baixando pacote')
        self.assertNotIn('PAINEL=', t['log'])
        self.assertNotIn(TOKEN_TESTE, t['log'])


class TestReconectarAdmin(PainelTestBase):
    def test_reconectar_valida_admin_e_atualiza_segredos_chmod_600(self):
        # Senha errada -> 401
        code_bad, _, _ = self.req('POST', '/api/admin/reconectar', {'senha': 'errada'})
        self.assertEqual(code_bad, 401)

        # Conta comum (nao admin) -> 403
        code_non_adm, _, _ = self.req('POST', '/api/admin/reconectar', {
            'usuario': self.upstream_state.non_admin_user,
            'senha': self.upstream_state.non_admin_pass,
        })
        self.assertEqual(code_non_adm, 403)

        # Conta admin com nova senha -> 200, atualiza segredos.env (0600) e limpa adminAuthErro
        self.upstream_state.admin_password = 'NovaSenhaDoDono!2026'
        with painel._trava:
            painel._admin_auth_erro[0] = True
        code_ok, _, raw = self.req('POST', '/api/admin/reconectar', {'senha': 'NovaSenhaDoDono!2026'})
        self.assertEqual(code_ok, 200)
        self.assertEqual(json.loads(raw), {'ok': True, 'admin': 'dono'})
        self.assertFalse(painel._admin_auth_erro[0])

        seg = painel.le_env(self.raiz / 'segredos.env')
        self.assertEqual(seg['ADMIN_SENHA'], 'NovaSenhaDoDono!2026')
        self.assertEqual(seg['PAINEL_TOKEN'], TOKEN_TESTE)
        modo = stat.S_IMODE((self.raiz / 'segredos.env').stat().st_mode)
        self.assertEqual(modo, 0o600)


class TestUsuariosEConvites(PainelTestBase):
    def test_usuarios_crud_e_protecao_contra_auto_remocao(self):
        code, _, raw = self.req('GET', '/api/usuarios?q=ana%20silva')
        self.assertEqual(code, 200)
        self.assertEqual(json.loads(raw)['total'], 2)
        self.assertTrue(any(p == '/api/admin/users?pageSize=50&q=ana%20silva' for m, p, _, _ in self.upstream_state.requests if m == 'GET'))

        # Reset senha valida ID
        self.assertEqual(self.req('POST', '/api/usuario/reset-senha', {'id': '../1'})[0], 400)
        code_rst, _, raw_rst = self.req('POST', '/api/usuario/reset-senha', {'id': '1002'})
        self.assertEqual(code_rst, 200)
        self.assertEqual(json.loads(raw_rst)['temporaryPassword'], 'TempPass#2026')

        # Cargo exige isAdmin booleano
        self.assertEqual(self.req('POST', '/api/usuario/cargo', {'id': '1002', 'isAdmin': 'true'})[0], 400)
        code_role, _, raw_role = self.req('POST', '/api/usuario/cargo', {'id': '1002', 'isAdmin': True})
        self.assertEqual(code_role, 200)
        self.assertTrue(json.loads(raw_role)['isAdmin'])

        # Impede remover a propria conta do admin logado (id=1001)
        code_self, _, _ = self.req('POST', '/api/usuario/remover', {'id': '1001'})
        self.assertEqual(code_self, 400)

        # Permite remover outro usuario
        code_del, _, raw_del = self.req('POST', '/api/usuario/remover', {'id': '1002'})
        self.assertEqual(code_del, 200)
        self.assertEqual(json.loads(raw_del), {'ok': True})

    def test_convites_listar_criar_revogar(self):
        self.assertEqual(self.req('GET', '/api/convites')[0], 200)
        code_c, _, raw_c = self.req('POST', '/api/convite', {'nome': 'Turma', 'usos': 3, 'dias': 7})
        self.assertEqual(code_c, 201)
        self.assertIn('/register?invite=tok-convite-novo', json.loads(raw_c)['link'])
        self.assertEqual(self.req('POST', '/api/convite/revogar', {'id': 'abc'})[0], 400)
        self.assertEqual(self.req('POST', '/api/convite/revogar', {'id': '2001'})[0], 200)


class TestConfig(PainelTestBase):
    def test_validacao_estrita_preservacao_segredos_e_religar_condicional(self):
        # Proibe caracteres de injecao em todos os campos
        for bad in [
            {'NOME_SERVIDOR': 'Axon\nCADASTRO_ABERTO=sim'},
            {'NOME_SERVIDOR': 'Axon;rm -rf /'},
            {'DOMINIO': 'chat.ok.com$(whoami)'},
            {'LIVEKIT_CLOUD_URL': 'http://inseguro.example'},
            {'MAX_UPLOAD_MB': 0},
            {'MAX_UPLOAD_MB': 1001},
            {'KOMODO': 'talvez'},
            {'CHAVE_DESCONHECIDA': '1'},
        ]:
            code, _, _ = self.req('POST', '/api/config', bad)
            self.assertEqual(code, 400, f'esperado 400 para {bad}')

        # Salvar MAX_UPLOAD_MB + NOME_SERVIDOR aplica ao vivo SEM disparar religar()
        with mock.patch.object(painel, 'roda_tarefa', return_value=True) as mock_roda:
            code, _, raw = self.req('POST', '/api/config', {
                'NOME_SERVIDOR': 'Meu Axon',
                'MAX_UPLOAD_MB': 150,
                'AUTO_UPDATE_CHECK': 'nao',
            })
            self.assertEqual(code, 200)
            self.assertFalse(json.loads(raw)['reiniciando'])
            mock_roda.assert_not_called()
            self.assertEqual(self.upstream_state.max_upload_mb, 150)
            self.assertEqual(self.upstream_state.instance_name, 'Meu Axon')

        # Grava segredo e confirma que omitir a chave NAO limpa, mas enviar "" limpa
        with mock.patch.object(painel, 'roda_tarefa', return_value=True) as mock_roda:
            code1, _, raw1 = self.req('POST', '/api/config', {
                'DOMINIO': 'chat.exemplo.com',
                'CLOUDFLARE_TUNNEL_TOKEN': TUNNEL_SECRET_TESTE,
            })
            self.assertEqual(code1, 200)
            self.assertTrue(json.loads(raw1)['reiniciando'])
            mock_roda.assert_called_once()
            self.assertEqual(painel.le_conf()['CLOUDFLARE_TUNNEL_TOKEN'], TUNNEL_SECRET_TESTE)

        with mock.patch.object(painel, 'roda_tarefa', return_value=True) as mock_roda:
            # Omite CLOUDFLARE_TUNNEL_TOKEN e envia None -> preserva valor
            code2, _, _ = self.req('POST', '/api/config', {
                'DOMINIO': 'chat2.exemplo.com',
                'CLOUDFLARE_TUNNEL_TOKEN': None,
            })
            self.assertEqual(code2, 200)
            self.assertEqual(painel.le_conf()['CLOUDFLARE_TUNNEL_TOKEN'], TUNNEL_SECRET_TESTE)

        with mock.patch.object(painel, 'roda_tarefa', return_value=True):
            # Envia "" explicitamente -> limpa o segredo
            code3, _, _ = self.req('POST', '/api/config', {'CLOUDFLARE_TUNNEL_TOKEN': ''})
            self.assertEqual(code3, 200)
            self.assertEqual(painel.le_conf()['CLOUDFLARE_TUNNEL_TOKEN'], '')


class TestBackups(PainelTestBase):
    def test_criar_listar_baixar_poda_path_traversal_e_restaurar(self):
        db_ativo = self.raiz / 'data' / 'backspace.db'
        _cria_sqlite_valido(db_ativo, linhas=5)

        # Cria backup manual online (sem derrubar container!)
        code, _, raw = self.req('POST', '/api/backups/criar', {})
        self.assertEqual(code, 201)
        criado = json.loads(raw)
        bk_id = criado['id']
        self.assertTrue(bk_id.startswith('manual-'))
        self.assertEqual(criado['origem'], 'manual')
        self.assertTrue(criado['verificado'])
        self.assertGreater(criado['tamanhoBytes'], 0)

        # Lista backups
        code_l, _, raw_l = self.req('GET', '/api/backups')
        self.assertEqual(code_l, 200)
        bks = json.loads(raw_l)['backups']
        self.assertEqual(len(bks), 1)
        self.assertEqual(bks[0]['id'], bk_id)

        # Baixar backup valido devolve SQLite com Content-Disposition
        code_dl, hdrs_dl, bin_dl = self.req('GET', f'/api/backups/baixar?id={bk_id}')
        self.assertEqual(code_dl, 200)
        self.assertEqual(hdrs_dl['content-disposition'], f'attachment; filename="axon-backup-{bk_id}.db"')
        self.assertTrue(bin_dl.startswith(b'SQLite format 3\x00'))

        # Path traversal e symlinks bloqueados
        for bad_id in ('../data', '..%2Fdata', 'a/b', 'manual-1/../segredos', '..', 'x'):
            c_bad, _, _ = self.req('GET', f'/api/backups/baixar?id={bad_id}')
            self.assertEqual(c_bad, 400, f'esperado 400 para id={bad_id}')

        # Symlink dentro de backups apontando para fora deve ser recusado
        sym_dir = self.raiz / 'backups' / 'manual-symlink'
        sym_dir.mkdir(parents=True)
        (sym_dir / 'backspace.db').symlink_to(self.raiz / 'segredos.env')
        c_sym, _, _ = self.req('GET', '/api/backups/baixar?id=manual-symlink')
        self.assertEqual(c_sym, 404)
        (sym_dir / 'backspace.db').unlink()
        sym_dir.rmdir()

        # Restaurar exige confirmar=True
        self.assertEqual(self.req('POST', '/api/backups/restaurar', {'id': bk_id, 'confirmar': False})[0], 400)
        self.assertEqual(self.req('POST', '/api/backups/restaurar', {'id': '../data', 'confirmar': True})[0], 400)

        # Modifica DB ativo e restaura backup original
        con = sqlite3.connect(str(db_ativo))
        con.execute('DELETE FROM itens;')
        con.commit()
        con.close()

        ok_proc = subprocess.CompletedProcess(['docker'], 0, '', '')
        with mock.patch.object(painel.subprocess, 'run', return_value=ok_proc):
            code_r, _, raw_r = self.req('POST', '/api/backups/restaurar', {'id': bk_id, 'confirmar': True})
            self.assertEqual(code_r, 202)
            pre_id = json.loads(raw_r)['backupPreRestauracao']
            self.assertTrue(pre_id.startswith('antes-restaurar-'))

            # Aguarda conclusao da tarefa em background
            for _ in range(50):
                with painel._trava:
                    if not painel._tarefa['rodando']:
                        break
                time.sleep(0.05)

        with painel._trava:
            self.assertTrue(painel._tarefa['ok'])
            self.assertEqual(painel._tarefa['etapaAtual'], 4)
            self.assertEqual(painel._tarefa['totalEtapas'], 4)

        con2 = sqlite3.connect(str(db_ativo))
        total_restaurado = con2.execute('SELECT COUNT(*) FROM itens;').fetchone()[0]
        con2.close()
        self.assertEqual(total_restaurado, 5)

        # Poda mantem no maximo 10 backups e restaurar o mais antigo nao pode apaga-lo
        for _ in range(11):
            painel.cria_backup_sqlite('manual', manter_max=10)
        lista_cheia = painel.lista_backups()
        self.assertEqual(len(lista_cheia), 10)
        mais_antigo = lista_cheia[-1]['id']
        with mock.patch.object(painel.subprocess, 'run', return_value=ok_proc):
            code_old, _, _ = self.req('POST', '/api/backups/restaurar', {'id': mais_antigo, 'confirmar': True})
            self.assertEqual(code_old, 202)
            for _ in range(50):
                with painel._trava:
                    if not painel._tarefa['rodando']:
                        break
                time.sleep(0.05)
        with painel._trava:
            self.assertTrue(painel._tarefa['ok'])

    def test_restauracao_ajusta_dono_1000_em_dir_e_volume_docker(self):
        db_ativo = self.raiz / 'data' / 'backspace.db'
        _cria_sqlite_valido(db_ativo, linhas=2)
        criado = painel.cria_backup_sqlite('manual', manter_max=10)
        ok_proc = subprocess.CompletedProcess(['docker'], 0, '', '')

        # Modo dir como root -> os.chown(destino_db, 1000, 1000) chamado
        with mock.patch.object(painel.subprocess, 'run', return_value=ok_proc), \
             mock.patch.object(painel.os, 'geteuid', return_value=0), \
             mock.patch.object(painel.os, 'chown') as mock_chown:
            code, _, _ = self.req('POST', '/api/backups/restaurar', {'id': criado['id'], 'confirmar': True})
            self.assertEqual(code, 202)
            for _ in range(50):
                with painel._trava:
                    if not painel._tarefa['rodando']:
                        break
                time.sleep(0.05)
        with painel._trava:
            self.assertTrue(painel._tarefa['ok'])
        alvos_chown = [(Path(c.args[0]).resolve(), c.args[1], c.args[2]) for c in mock_chown.call_args_list]
        self.assertIn((db_ativo.resolve(), 1000, 1000), alvos_chown)

        # Modo volume Docker (AXON_DADOS=axon-dados): backup e restore usam -u 0:0 e chown 1000:1000
        (self.raiz / 'compose.env').write_text(
            f'AXON_PORTA={self.upstream_port}\n'
            'AXON_DADOS=axon-dados\n'
            'COMPOSE_PROFILES=voz-ponte,link\n',
            encoding='utf-8',
        )
        comandos_docker: list[list[str]] = []

        def fake_docker_vol(cmd, **kwargs):
            comandos_docker.append(list(cmd))
            # No cria_backup_sqlite modo vol (origem=axon-dados:/src:ro -> destino sob self.raiz), simula a copia
            if (
                len(cmd) >= 3
                and cmd[:2] == ['docker', 'run']
                and 'axon-dados:/src:ro' in cmd
            ):
                dst_arg = next((a for a in cmd if a.endswith(':/dst')), '')
                if dst_arg.startswith(str(self.raiz)):
                    dst_host = Path(dst_arg[:-5])
                    if not (dst_host / 'backspace.db').exists():
                        _cria_sqlite_valido(dst_host / 'backspace.db', linhas=3)
            return ok_proc

        with mock.patch.object(painel.subprocess, 'run', side_effect=fake_docker_vol):
            bk_vol = painel.cria_backup_sqlite('manual', manter_max=10)
            self.assertTrue(bk_vol['verificado'])
            code_v, _, _ = self.req('POST', '/api/backups/restaurar', {'id': bk_vol['id'], 'confirmar': True})
            self.assertEqual(code_v, 202)
            for _ in range(50):
                with painel._trava:
                    if not painel._tarefa['rodando']:
                        break
                time.sleep(0.05)

        with painel._trava:
            self.assertTrue(painel._tarefa['ok'])
        runs_vol = [c for c in comandos_docker if c[:2] == ['docker', 'run']]
        self.assertGreaterEqual(len(runs_vol), 2)
        for cmd in runs_vol:
            self.assertIn('-u', cmd)
            self.assertEqual(cmd[cmd.index('-u') + 1], '0:0')
        restore_cmds = [c for c in runs_vol if any('chown 1000:1000 /dst/backspace.db' in arg for arg in c)]
        self.assertEqual(len(restore_cmds), 1)
        self.assertEqual(painel._dados_origem(), ('vol', 'axon-dados'))
        self.assertFalse((Path.cwd() / 'axon-dados').exists())


class TestLogsDiagnosticoDesligar(PainelTestBase):
    def test_logs_allowlist_linhas_e_redacao_segredos(self):
        # Allowlist fechada
        self.assertEqual(self.req('GET', '/api/logs?servico=evil-container')[0], 400)
        self.assertEqual(self.req('GET', '/api/logs?servico=axon&linhas=abc')[0], 400)

        fake_log = (
            f'2026-12-08T10:00:00Z INFO start\n'
            f'2026-12-08T10:00:01Z Authorization: Bearer supersecretjwt12345\n'
            f'2026-12-08T10:00:02Z ADMIN_SENHA={SENHA_ADMIN_INICIAL}\n'
            f'2026-12-08T10:00:03Z password="mysecretpassword"\n'
            f'2026-12-08T10:00:04Z {{"token": "json_secret_tok_999", "secret": "json_sec_888"}}\n'
            f'PAINEL=http://127.0.0.1:8095/#t={TOKEN_TESTE}\n'
        )
        ok_proc = subprocess.CompletedProcess(['docker'], 0, fake_log, '')
        with mock.patch.object(painel.subprocess, 'run', return_value=ok_proc) as mock_run:
            code, _, raw = self.req('GET', '/api/logs?servico=axon&linhas=9999')
        self.assertEqual(code, 200)
        d = json.loads(raw)
        self.assertEqual(d['servico'], 'axon')
        self.assertEqual(d['linhas'], 400)  # clamped ao teto 400
        self.assertIn('--tail', mock_run.call_args[0][0])
        self.assertNotIn(SENHA_ADMIN_INICIAL, d['texto'])
        self.assertNotIn(TOKEN_TESTE, d['texto'])
        self.assertNotIn('supersecretjwt12345', d['texto'])
        self.assertNotIn('mysecretpassword', d['texto'])
        self.assertNotIn('json_secret_tok_999', d['texto'])
        self.assertNotIn('json_sec_888', d['texto'])
        self.assertIn('[REDACTED]', d['texto'])

    def test_diagnostico_bateria_completa_e_anonimizacao(self):
        _cria_sqlite_valido(self.raiz / 'data' / 'backspace.db', linhas=2)
        (self.raiz / '.link-publico').write_text('meu-teste.trycloudflare.com\n', encoding='utf-8')
        fake_conts = [
            {'nome': 'axon', 'estado': 'running', 'status': 'Up 2 hours (healthy)'},
            {'nome': 'axon-caddy', 'estado': 'running', 'status': 'Up 2 hours'},
            {'nome': 'axon-livekit', 'estado': 'running', 'status': 'Up 2 hours'},
            {'nome': 'axon-link', 'estado': 'running', 'status': 'Up 2 hours'},
        ]
        twirp_url = f'http://127.0.0.1:{self.upstream_port}/twirp/livekit.RoomService/ListRooms'
        with mock.patch.object(painel, 'containers', return_value=fake_conts), \
             mock.patch.object(painel, '_livekit_twirp_url', return_value=twirp_url), \
             mock.patch.object(painel, '_consulta_doh', return_value=['104.21.1.1']):
            code, _, raw = self.req('GET', '/api/diagnostico')
        self.assertEqual(code, 200)
        d = json.loads(raw)
        self.assertIn(d['resumo'], ('ok', 'aviso'))
        ids = {i['id'] for i in d['itens']}
        self.assertEqual(ids, {'api_health', 'instance_info', 'livekit', 'tunel_dns', 'sqlite', 'disco', 'memoria', 'containers'})
        por_id = {i['id']: i for i in d['itens']}
        self.assertEqual(por_id['instance_info']['titulo'], 'Informações da instância')
        self.assertTrue(por_id['instance_info']['detalhe'].startswith('Versão '))
        self.assertEqual(por_id['livekit']['titulo'], 'Voz e vídeo (LiveKit local)')
        self.assertEqual(por_id['tunel_dns']['titulo'], 'Túnel e DNS público')
        self.assertIn('registro(s)', por_id['tunel_dns']['detalhe'])
        self.assertEqual(por_id['disco']['titulo'], 'Espaço livre em disco')
        self.assertEqual(por_id['memoria']['titulo'], 'Memória RAM')
        for segredo in (TOKEN_TESTE, SENHA_ADMIN_INICIAL, LK_LOCAL_SECRET_TESTE):
            self.assertNotIn(segredo, d['textoAnonimizado'])

    def test_desligar_exige_confirmacao_e_dispara_compose_stop(self):
        self.assertEqual(self.req('POST', '/api/desligar', {})[0], 400)
        self.assertEqual(self.req('POST', '/api/desligar', {'confirmar': False})[0], 400)

        with mock.patch.object(painel, 'roda_tarefa', return_value=True) as mock_roda:
            code, _, raw = self.req('POST', '/api/desligar', {'confirmar': True})
        self.assertEqual(code, 202)
        self.assertEqual(json.loads(raw), {'ok': True})
        cmd = mock_roda.call_args[0][1]
        self.assertEqual(cmd[:3], ['docker', 'compose', '--env-file'])
        self.assertEqual(cmd[-1], 'stop')

    def test_axon_offline_retorna_json_503_e_bordas_reiniciar_restaurar(self):
        # Simula container axon parado (URLError / ConnectionRefusedError)
        err_rede = painel.urllib.error.URLError('Connection refused')
        with mock.patch.object(painel, 'api_axon', side_effect=err_rede):
            for rota in ('/api/transmissao', '/api/convites', '/api/usuarios'):
                code, hdrs, raw = self.req('GET', rota)
                self.assertEqual(code, 503, f'esperado 503 em GET {rota}')
                self.assertIn('application/json', hdrs.get('content-type', ''))
                self.assertIn('erro', json.loads(raw))

            for rota, body in (
                ('/api/admin/reconectar', {'senha': 'abc'}),
                ('/api/convite', {'nome': 'Teste'}),
                ('/api/usuario/reset-senha', {'id': '1002'}),
            ):
                code, hdrs, raw = self.req('POST', rota, body)
                self.assertEqual(code, 503, f'esperado 503 em POST {rota}')
                self.assertIn('application/json', hdrs.get('content-type', ''))
                self.assertIn('erro', json.loads(raw))

        # POST /api/reiniciar sem .pacote retorna 400 (nunca passa literal 'None')
        (self.raiz / '.pacote').unlink()
        code_r, _, raw_r = self.req('POST', '/api/reiniciar', {})
        self.assertEqual(code_r, 400)
        self.assertIn('pacote', json.loads(raw_r)['erro'])

        # POST /api/backups/restaurar com tarefa rodando NAO cria backup pre-restauracao
        _cria_sqlite_valido(self.raiz / 'data' / 'backspace.db', linhas=2)
        criado = painel.cria_backup_sqlite('manual', manter_max=10)
        antes_bks = {b['id'] for b in painel.lista_backups()}
        with painel._trava:
            painel._tarefa['rodando'] = True
        code_busy, _, _ = self.req('POST', '/api/backups/restaurar', {'id': criado['id'], 'confirmar': True})
        self.assertEqual(code_busy, 400)
        depois_bks = {b['id'] for b in painel.lista_backups()}
        self.assertEqual(antes_bks, depois_bks)

    def test_hardening_unicode_splitlines_redos_e_ordem_config(self):
        # 1. Separadores Unicode (\x85, \u2028, \u2029) e controle bloqueados em config e reconectar
        for ch in ('\x85', '\u2028', '\u2029', '\x00', '\x1b'):
            self.assertEqual(self.req('POST', '/api/config', {'NOME_SERVIDOR': f'Axon{ch}CADASTRO_ABERTO=sim'})[0], 400)
            self.assertEqual(self.req('POST', '/api/admin/reconectar', {'senha': f'abc{ch}JWT_SECRET=x'})[0], 400)

        # 2. _split_linhas_crlf / le_conf / le_env NAO quebram linhas em \u2028 / \x85
        (self.pkg / 'axon.conf').write_text('NOME_SERVIDOR=Axon\u2028INJETADO=sim\nCADASTRO_ABERTO=nao\n', encoding='utf-8')
        conf_lida = painel.le_conf()
        self.assertNotIn('INJETADO', conf_lida)
        self.assertEqual(conf_lida.get('CADASTRO_ABERTO'), 'nao')

        # 3. Se o Axon recusar PATCH /api/settings/instance (ao_vivo), axon.conf NAO e mutado
        (self.pkg / 'axon.conf').write_text('NOME_SERVIDOR=Original\nCADASTRO_ABERTO=nao\n', encoding='utf-8')
        with mock.patch.object(painel, 'api_admin', return_value=(400, {'error': 'recusado'})):
            code_fail, _, _ = self.req('POST', '/api/config', {'NOME_SERVIDOR': 'NovoQueFalha'})
        self.assertEqual(code_fail, 400)
        self.assertEqual(painel.le_conf().get('NOME_SERVIDOR'), 'Original')

        # 4. redige_segredos executa em tempo linear mesmo com entrada adversarial (sem ReDoS)
        t0 = time.monotonic()
        res = painel.redige_segredos(('A' * 50000) + 'TOKEN=segredo123456')
        dt = time.monotonic() - t0
        self.assertLess(dt, 0.25)
        self.assertNotIn('segredo123456', res)


class TestRegressoesHardening(PainelTestBase):
    def test_backup_baixar_erro_apos_cabecalhos_nao_emite_json_500(self):
        import io
        import socket as sock_mod

        db_ativo = self.raiz / 'data' / 'backspace.db'
        _cria_sqlite_valido(db_ativo, linhas=3)
        criado = painel.cria_backup_sqlite('manual', manter_max=10)
        bk_id = criado['id']

        # 1. Falha APOS end_headers() (durante copyfileobj): nao pode escrever HTTP 500 nem JSON no stream
        def fake_copy_fail(src, dst, *args, **kwargs):
            dst.write(src.read(16))
            dst.flush()
            raise OSError('falha de leitura no meio do envio')

        stderr_buf = io.StringIO()
        with mock.patch.object(painel.shutil, 'copyfileobj', side_effect=fake_copy_fail), \
             mock.patch.object(painel.sys, 'stderr', stderr_buf):
            s = sock_mod.create_connection(('127.0.0.1', self.painel_port), timeout=5)
            try:
                req_raw = (
                    f'GET /api/backups/baixar?id={bk_id} HTTP/1.1\r\n'
                    f'Host: 127.0.0.1:{self.painel_port}\r\n'
                    f'X-Painel-Token: {TOKEN_TESTE}\r\n'
                    f'Connection: close\r\n\r\n'
                ).encode('ascii')
                s.sendall(req_raw)
                chunks = []
                while True:
                    data = s.recv(4096)
                    if not data:
                        break
                    chunks.append(data)
            finally:
                s.close()

        bruto = b''.join(chunks)
        self.assertTrue(bruto.startswith(b'HTTP/1.0 200 OK\r\n') or bruto.startswith(b'HTTP/1.1 200 OK\r\n'))
        self.assertIn(b'SQLite format 3\x00', bruto)
        self.assertNotIn(b'HTTP/1.0 500', bruto)
        self.assertNotIn(b'HTTP/1.1 500', bruto)
        self.assertNotIn(b'"erro"', bruto)
        self.assertIn('erro ao enviar backup', stderr_buf.getvalue())

        # 2. Falha ANTES de end_headers() (ao abrir o arquivo): devolve JSON 500 limpo
        real_open = open
        alvo_db = str((self.raiz / 'backups' / bk_id / 'backspace.db').resolve())

        def fake_open_fail(file, *args, **kwargs):
            if str(Path(file).resolve()) == alvo_db:
                raise PermissionError('sem permissao de leitura')
            return real_open(file, *args, **kwargs)

        with mock.patch('builtins.open', side_effect=fake_open_fail):
            code_err, hdrs_err, raw_err = self.req('GET', f'/api/backups/baixar?id={bk_id}')
        self.assertEqual(code_err, 500)
        self.assertIn('application/json', hdrs_err.get('content-type', ''))
        self.assertIn('falha ao ler backup', json.loads(raw_err)['erro'])

    def test_backups_criar_serializado_com_tarefas_ativas(self):
        db_ativo = self.raiz / 'data' / 'backspace.db'
        _cria_sqlite_valido(db_ativo, linhas=3)

        # Se outra tarefa ja esta rodando -> 409 sem criar backup
        antes = {b['id'] for b in painel.lista_backups()}
        with painel._trava:
            painel._tarefa['rodando'] = True
        code_busy, _, raw_busy = self.req('POST', '/api/backups/criar', {})
        self.assertEqual(code_busy, 409)
        self.assertIn('erro', json.loads(raw_busy))
        self.assertEqual({b['id'] for b in painel.lista_backups()}, antes)
        with painel._trava:
            painel._tarefa['rodando'] = False

        # Durante criacao de backup em curso, segunda chamada concorrente tambem recebe 409
        entrou = threading.Event()
        libera = threading.Event()
        real_cria = painel.cria_backup_sqlite

        def cria_lento(*args, **kwargs):
            entrou.set()
            libera.wait(timeout=5)
            return real_cria(*args, **kwargs)

        res_primeiro: dict = {}

        def faz_primeiro():
            res_primeiro['resp'] = self.req('POST', '/api/backups/criar', {})

        with mock.patch.object(painel, 'cria_backup_sqlite', side_effect=cria_lento):
            th = threading.Thread(target=faz_primeiro)
            th.start()
            self.assertTrue(entrou.wait(timeout=5))
            code_conc, _, _ = self.req('POST', '/api/backups/criar', {})
            self.assertEqual(code_conc, 409)
            libera.set()
            th.join(timeout=5)

        self.assertEqual(res_primeiro['resp'][0], 201)
        with painel._trava:
            self.assertFalse(painel._tarefa['rodando'])

    def test_restaurar_segura_trava_durante_pre_backup_sem_toctou(self):
        db_ativo = self.raiz / 'data' / 'backspace.db'
        _cria_sqlite_valido(db_ativo, linhas=3)
        criado = painel.cria_backup_sqlite('manual', manter_max=10)
        ok_proc = subprocess.CompletedProcess(['docker'], 0, '', '')

        real_cria = painel.cria_backup_sqlite
        observado: dict = {}

        def cria_com_sonda(*args, **kwargs):
            with painel._trava:
                observado['rodando_no_pre_backup'] = painel._tarefa['rodando']
            observado['backup_concorrente_status'] = self.req('POST', '/api/backups/criar', {})[0]
            observado['restore_concorrente_status'] = self.req(
                'POST', '/api/backups/restaurar', {'id': criado['id'], 'confirmar': True}
            )[0]
            return real_cria(*args, **kwargs)

        with mock.patch.object(painel, 'cria_backup_sqlite', side_effect=cria_com_sonda), \
             mock.patch.object(painel.subprocess, 'run', return_value=ok_proc):
            code, _, _ = self.req('POST', '/api/backups/restaurar', {'id': criado['id'], 'confirmar': True})
            self.assertEqual(code, 202)
            for _ in range(50):
                with painel._trava:
                    if not painel._tarefa['rodando']:
                        break
                time.sleep(0.05)

        self.assertTrue(observado.get('rodando_no_pre_backup'))
        self.assertEqual(observado.get('backup_concorrente_status'), 409)
        self.assertEqual(observado.get('restore_concorrente_status'), 400)
        with painel._trava:
            self.assertTrue(painel._tarefa['ok'])

        # Se ocorrer erro inesperado antes de iniciar thread, a trava deve ser liberada
        with mock.patch.object(painel, '_dados_origem', side_effect=OSError('falha io')):
            code_err, _, _ = self.req('POST', '/api/backups/restaurar', {'id': criado['id'], 'confirmar': True})
        self.assertEqual(code_err, 500)
        with painel._trava:
            self.assertFalse(painel._tarefa['rodando'])

    def test_link_novo_nao_derruba_tunel_quando_ocupado(self):
        with painel._trava:
            painel._tarefa['rodando'] = True
        with mock.patch.object(painel, 'docker') as mock_docker, \
             mock.patch.object(painel.subprocess, 'Popen') as mock_popen:
            code_busy, _, _ = self.req('POST', '/api/link/novo', {})
        self.assertEqual(code_busy, 400)
        mock_docker.assert_not_called()
        mock_popen.assert_not_called()

        with painel._trava:
            painel._tarefa['rodando'] = False
        with mock.patch.object(painel, 'docker') as mock_docker, \
             mock.patch.object(painel, 'roda_tarefa', return_value=True) as mock_roda:
            code_ok, _, raw_ok = self.req('POST', '/api/link/novo', {})
        self.assertEqual(code_ok, 202)
        self.assertEqual(json.loads(raw_ok), {'ok': True})
        mock_docker.assert_not_called()
        mock_roda.assert_called_once()
        cmd = mock_roda.call_args[0][1]
        self.assertIn('docker rm -f axon-link', ' '.join(cmd))

    def test_config_infra_ocupado_nao_mente_reiniciando_true(self):
        with painel._trava:
            painel._tarefa['rodando'] = True
        code, _, raw = self.req('POST', '/api/config', {'KOMODO': 'sim'})
        self.assertEqual(code, 409)
        dados = json.loads(raw)
        self.assertFalse(dados['reiniciando'])
        self.assertTrue(dados['reinicioPendente'])
        self.assertTrue(dados['salvo'])
        self.assertIn('acao rodando', dados['erro'])
        self.assertEqual(painel.le_conf().get('KOMODO'), 'sim')

    def test_le_env_preserva_espacos_em_senhas(self):
        env_arq = self.raiz / 'teste-espacos.env'
        env_arq.write_bytes(
            b'ADMIN_SENHA=  senha com espacos  \n'
            b'QUOTED="  com aspas  "\n'
            b"SINGLE='  simples  '\n"
            b'UNMATCHED="so-uma-aspa\n'
            b'CRLF=  valor crlf  \r\n'
        )
        lido = painel.le_env(env_arq)
        self.assertEqual(lido['ADMIN_SENHA'], '  senha com espacos  ')
        self.assertEqual(lido['QUOTED'], '  com aspas  ')
        self.assertEqual(lido['SINGLE'], '  simples  ')
        self.assertEqual(lido['UNMATCHED'], '"so-uma-aspa')
        self.assertEqual(lido['CRLF'], '  valor crlf  ')

        # Round-trip completo em reconectar_admin + _login_admin com senha com espacos nas pontas
        senha_espacada = '  Senha Espacada! 2026  '
        self.upstream_state.admin_password = senha_espacada
        code_rec, _, _ = self.req('POST', '/api/admin/reconectar', {'senha': senha_espacada})
        self.assertEqual(code_rec, 200)
        self.assertEqual(painel.le_env(self.raiz / 'segredos.env')['ADMIN_SENHA'], senha_espacada)
        with painel._trava:
            painel._token_cache.update(token='', quando=0.0, user_id='')
        tok, _ = painel._login_admin()
        self.assertEqual(tok, self.upstream_state.admin_token)


if __name__ == '__main__':
    unittest.main()
