#!/usr/bin/env python3
"""Monta Migrar-Axon-Servidor.zip (~50-200 KB): atualizador de migracao para
instalacoes antigas do Axon Servidor Portatil no Windows.

Uso:
  python3 montar-migracao.py [--out /caminho/Migrar-Axon-Servidor.zip] [--exe "/caminho/Axon Servidor.exe"]

Empacota:
  Migrar-Axon-Servidor/Atualizar-Axon-Servidor.cmd
  Migrar-Axon-Servidor/migrar.ps1
  Migrar-Axon-Servidor/LEIA-ME.txt
  Migrar-Axon-Servidor/carga/scripts/Axon.ps1
  Migrar-Axon-Servidor/carga/scripts/servidor/{axon-start.sh,axon-update.sh,compose.yaml,Caddyfile,komodo-registrar.sh,painel/painel.py,painel/index.html}
  Migrar-Axon-Servidor/carga/Axon Servidor.exe  (quando fornecido via --exe ou encontrado no build)
"""
import argparse
import sys
import zipfile
from pathlib import Path

AQUI = Path(__file__).resolve().parent
PORTATIL = AQUI.parent
REPO_ROOT = PORTATIL.parent
SRV = PORTATIL / 'distro' / 'rootfs' / 'opt' / 'axon'

SERVER_FILES = [
    'axon-start.sh',
    'axon-update.sh',
    'compose.yaml',
    'Caddyfile',
    'komodo-registrar.sh',
    'painel/painel.py',
    'painel/index.html',
]

CRLF_EXTS = ('.cmd', '.ps1', '.txt')
BIN_EXTS = ('.exe', '.ico', '.png', '.gz')


def main() -> int:
    parser = argparse.ArgumentParser(description='Monta o pacote leve Migrar-Axon-Servidor.zip')
    parser.add_argument(
        '--out',
        default=str(PORTATIL.parent / 'release-assets' / 'Migrar-Axon-Servidor.zip'),
        help='Caminho do arquivo .zip de saida',
    )
    parser.add_argument(
        '--exe',
        default='',
        help='Caminho opcional para o binario compilado "Axon Servidor.exe"',
    )
    parser.add_argument(
        '--require-exe',
        action='store_true',
        help='Falha se "Axon Servidor.exe" nao for fornecido nem encontrado no build',
    )
    args = parser.parse_args()

    out_path = Path(args.out).resolve()
    out_path.parent.mkdir(parents=True, exist_ok=True)

    arquivos: dict[str, Path] = {
        'Migrar-Axon-Servidor/Atualizar-Axon-Servidor.cmd': AQUI / 'Atualizar-Axon-Servidor.cmd',
        'Migrar-Axon-Servidor/migrar.ps1': AQUI / 'migrar.ps1',
        'Migrar-Axon-Servidor/LEIA-ME.txt': AQUI / 'LEIA-ME.txt',
        'Migrar-Axon-Servidor/LICENSE': REPO_ROOT / 'LICENSE',
        'Migrar-Axon-Servidor/NOTICE': REPO_ROOT / 'NOTICE',
        'Migrar-Axon-Servidor/carga/scripts/Axon.ps1': PORTATIL / 'windows' / 'scripts' / 'Axon.ps1',
    }
    for rel in SERVER_FILES:
        arquivos[f'Migrar-Axon-Servidor/carga/scripts/servidor/{rel}'] = SRV / rel

    exe_path: Path | None = None
    if args.exe:
        cand = Path(args.exe).resolve()
        if not cand.is_file():
            print(f'ERRO: --exe nao encontrado: {cand}', file=sys.stderr)
            return 1
        exe_path = cand
    else:
        default_exe = PORTATIL / 'instalador' / 'dist' / 'Axon Servidor.exe'
        if default_exe.is_file():
            exe_path = default_exe

    if exe_path is not None:
        arquivos['Migrar-Axon-Servidor/carga/Axon Servidor.exe'] = exe_path
    elif args.require_exe:
        print('ERRO: "Axon Servidor.exe" obrigatorio com --require-exe mas nao encontrado.', file=sys.stderr)
        return 1
    else:
        print('AVISO: "Axon Servidor.exe" nao incluido (passe --exe para embutir o launcher compilado).', file=sys.stderr)

    for zip_name, src in arquivos.items():
        if not src.is_file():
            print(f'ERRO: arquivo obrigatorio ausente: {src}', file=sys.stderr)
            return 1

    tmp_path = out_path.with_suffix('.zip.tmp')
    with zipfile.ZipFile(tmp_path, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for zip_name, src in arquivos.items():
            raw = src.read_bytes()
            if zip_name.endswith(BIN_EXTS):
                zf.writestr(zip_name, raw)
                continue
            normalized = raw.replace(b'\r\n', b'\n')
            if zip_name.endswith(CRLF_EXTS):
                normalized = normalized.replace(b'\n', b'\r\n')
            zf.writestr(zip_name, normalized)

    tmp_path.replace(out_path)
    kb = out_path.stat().st_size / 1024.0
    print(f'OK: {out_path} ({kb:.1f} KB, {len(arquivos)} arquivos)')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
