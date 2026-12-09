"""Zipa o pacote Axon-Servidor guardando permissoes Unix.

O zip do Windows (Explorer, .NET) nao marca arquivos como executaveis, e no
Mac/Linux o duplo clique em "Axon Servidor.command" falharia. Aqui cada
entrada sai como "feita no Unix" com o modo certo. Sem compressao: os .tar.gz
ja vem comprimidos e o resto e pequeno.

    python zipar.py <pasta-do-pacote> <saida.zip>
"""
import os
import sys
import time
import zipfile

EXECUTAVEIS = ('.sh', '.command', '.exe', '.cmd')


def main() -> None:
    pasta, saida = os.path.abspath(sys.argv[1]), os.path.abspath(sys.argv[2])
    raiz = os.path.basename(pasta)
    tmp = saida + '.part'
    with zipfile.ZipFile(tmp, 'w', zipfile.ZIP_STORED, allowZip64=True) as z:
        for dirpath, dirnames, arquivos in os.walk(pasta):
            dirnames.sort()
            rel_dir = os.path.relpath(dirpath, pasta).replace(os.sep, '/')
            nome_dir = raiz + '/' + ('' if rel_dir == '.' else rel_dir + '/')
            info = zipfile.ZipInfo(nome_dir, time.localtime(os.path.getmtime(dirpath))[:6])
            info.create_system = 3
            info.external_attr = (0o40755 << 16) | 0x10
            z.writestr(info, b'')
            for nome in sorted(arquivos):
                caminho = os.path.join(dirpath, nome)
                info = zipfile.ZipInfo(nome_dir + nome, time.localtime(os.path.getmtime(caminho))[:6])
                info.create_system = 3
                modo = 0o100755 if nome.endswith(EXECUTAVEIS) else 0o100644
                info.external_attr = modo << 16
                info.compress_type = zipfile.ZIP_STORED
                info.file_size = os.path.getsize(caminho)
                with open(caminho, 'rb') as origem, z.open(info, 'w', force_zip64=info.file_size > 0x7FFFFFFF) as destino:
                    while True:
                        bloco = origem.read(8 << 20)
                        if not bloco:
                            break
                        destino.write(bloco)
    os.replace(tmp, saida)


if __name__ == '__main__':
    main()
