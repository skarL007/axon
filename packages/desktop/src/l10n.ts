/**
 * The few strings the main process shows on its own: tray and application
 * menu items, update actions, and the recovery and instance-picker pages.
 *
 * The renderer owns the language choice and reports it over the
 * `set-language` IPC channel; main remembers it in userData so the tray is
 * right from the first paint on the next launch. Before the renderer has
 * ever said anything, the OS locale decides.
 *
 * This is deliberately not i18next: the main process has under thirty
 * strings and no React, and pulling the library into the Electron bundle
 * for that would be weight without benefit. Keys mirror the web's
 * `desktop` namespace conventions so the two are easy to compare.
 */
import { app } from 'electron';
import fs from 'fs';
import path from 'path';

export type DesktopLanguage = 'en' | 'pt-BR' | 'es' | 'fr' | 'de' | 'it' | 'ja' | 'ko' | 'ru' | 'zh';

const DESKTOP_LANGUAGES: readonly DesktopLanguage[] = ['en', 'pt-BR', 'es', 'fr', 'de', 'it', 'ja', 'ko', 'ru', 'zh'];

const en = {
  'tray.show': 'Show Axon',
  'tray.hide': 'Hide',
  'tray.changeInstance': 'Change Instance',
  'tray.sourceCode': 'Source code (AGPL)',
  'tray.quit': 'Quit',
  'menu.edit': 'Edit',
  'menu.window': 'Window',
  'update.check': 'Check for Updates…',
  'update.checkAfterFailure': 'Check for Updates… (last attempt failed)',
  'update.checking': 'Checking for Updates…',
  'update.downloading': 'Downloading Update…',
  'update.ready': 'Update Ready',
  'update.available': 'Update Available',
  'update.restartToInstall': 'Restart to Install Update',
  'update.downloadVersion': 'Download Axon {version}…',
  'update.download': 'Download the Update…',
  'localServer.cancel': 'Cancel',
  'localServer.stop': 'Stop',
  'localServer.shutdown': 'Shut down WSL',
  'localServer.apply': 'Apply limits',
  'localServer.stackTitle': 'Stop the local server?',
  'localServer.stackMessage': 'This stops the containers of the Axon server on this PC. Everyone connected to it is disconnected.',
  'localServer.wslTitle': 'Shut down WSL?',
  'localServer.wslMessage': 'This shuts down WSL: ALL Linux distributions and ALL containers on this PC stop, not only Axon, and anything unsaved in them is lost.',
  'localServer.limitsTitle': 'Change the server limits?',
  'localServer.limitsMessage': 'This changes the memory and CPU limits of the running server. If memory is lowered below what the server needs, it can be killed and restarted.',
} as const;

export type DesktopStringKey = keyof typeof en;

type Catalog = Record<DesktopStringKey, string>;

const ru: Catalog = {
  'tray.show': 'Показать Axon',
  'tray.hide': 'Скрыть',
  'tray.changeInstance': 'Сменить сервер',
  'tray.sourceCode': 'Исходный код (AGPL)',
  'tray.quit': 'Выйти',
  'menu.edit': 'Правка',
  'menu.window': 'Окно',
  'update.check': 'Проверить обновления…',
  'update.checkAfterFailure': 'Проверить обновления… (последняя попытка не удалась)',
  'update.checking': 'Проверка обновлений…',
  'update.downloading': 'Загрузка обновления…',
  'update.ready': 'Обновление готово',
  'update.available': 'Доступно обновление',
  'update.restartToInstall': 'Перезапустить для установки',
  'update.downloadVersion': 'Скачать Axon {version}…',
  'update.download': 'Скачать обновление…',
  'localServer.cancel': 'Отмена',
  'localServer.stop': 'Остановить',
  'localServer.shutdown': 'Выключить WSL',
  'localServer.apply': 'Применить лимиты',
  'localServer.stackTitle': 'Остановить локальный сервер?',
  'localServer.stackMessage': 'Будут остановлены контейнеры сервера Axon на этом компьютере. Все подключённые будут отключены.',
  'localServer.wslTitle': 'Выключить WSL?',
  'localServer.wslMessage': 'WSL будет выключен: остановятся ВСЕ дистрибутивы Linux и ВСЕ контейнеры на этом компьютере, а не только Axon, а несохранённые данные в них будут потеряны.',
  'localServer.limitsTitle': 'Изменить лимиты сервера?',
  'localServer.limitsMessage': 'Будут изменены лимиты памяти и процессора работающего сервера. Если память уменьшить ниже необходимой, сервер может быть завершён и перезапущен.',
};

const de: Catalog = {
  'tray.show': 'Axon anzeigen',
  'tray.hide': 'Ausblenden',
  'tray.changeInstance': 'Instanz wechseln',
  'tray.sourceCode': 'Quellcode (AGPL)',
  'tray.quit': 'Beenden',
  'menu.edit': 'Bearbeiten',
  'menu.window': 'Fenster',
  'update.check': 'Nach Updates suchen…',
  'update.checkAfterFailure': 'Nach Updates suchen… (letzter Versuch fehlgeschlagen)',
  'update.checking': 'Suche nach Updates…',
  'update.downloading': 'Update wird heruntergeladen…',
  'update.ready': 'Update bereit',
  'update.available': 'Update verfügbar',
  'update.restartToInstall': 'Neu starten und Update installieren',
  'update.downloadVersion': 'Axon {version} herunterladen…',
  'update.download': 'Update herunterladen…',
  'localServer.cancel': 'Abbrechen',
  'localServer.stop': 'Stoppen',
  'localServer.shutdown': 'WSL herunterfahren',
  'localServer.apply': 'Limits anwenden',
  'localServer.stackTitle': 'Lokalen Server stoppen?',
  'localServer.stackMessage': 'Dadurch werden die Container des Axon-Servers auf diesem PC gestoppt. Alle verbundenen Personen werden getrennt.',
  'localServer.wslTitle': 'WSL herunterfahren?',
  'localServer.wslMessage': 'Dadurch wird WSL heruntergefahren: ALLE Linux-Distributionen und ALLE Container auf diesem PC werden gestoppt, nicht nur Axon, und nicht gespeicherte Daten darin gehen verloren.',
  'localServer.limitsTitle': 'Server-Limits ändern?',
  'localServer.limitsMessage': 'Dadurch ändern sich die Speicher- und CPU-Limits des laufenden Servers. Wird der Speicher unter den Bedarf gesenkt, kann der Server beendet und neu gestartet werden.',
};

const zh: Catalog = {
  'tray.show': '显示 Axon',
  'tray.hide': '隐藏',
  'tray.changeInstance': '切换实例',
  'tray.sourceCode': '源代码 (AGPL)',
  'tray.quit': '退出',
  'menu.edit': '编辑',
  'menu.window': '窗口',
  'update.check': '检查更新…',
  'update.checkAfterFailure': '检查更新…（上次尝试失败）',
  'update.checking': '正在检查更新…',
  'update.downloading': '正在下载更新…',
  'update.ready': '更新已就绪',
  'update.available': '有可用更新',
  'update.restartToInstall': '重启以安装更新',
  'update.downloadVersion': '下载 Axon {version}…',
  'update.download': '下载更新…',
  'localServer.cancel': '取消',
  'localServer.stop': '停止',
  'localServer.shutdown': '关闭 WSL',
  'localServer.apply': '应用限制',
  'localServer.stackTitle': '停止本地服务器？',
  'localServer.stackMessage': '这将停止此电脑上 Axon 服务器的容器，所有已连接的人都会被断开。',
  'localServer.wslTitle': '关闭 WSL？',
  'localServer.wslMessage': '这将关闭 WSL：此电脑上所有 Linux 发行版和所有容器都会停止，不只是 Axon，其中未保存的内容会丢失。',
  'localServer.limitsTitle': '更改服务器限制？',
  'localServer.limitsMessage': '这将更改正在运行的服务器的内存和 CPU 限制。如果内存降到所需值以下，服务器可能被终止并重启。',
};

const ptBR: Catalog = {
  'tray.show': 'Mostrar o Axon',
  'tray.hide': 'Ocultar',
  'tray.changeInstance': 'Trocar de instância',
  'tray.sourceCode': 'Código-fonte (AGPL)',
  'tray.quit': 'Sair',
  'menu.edit': 'Editar',
  'menu.window': 'Janela',
  'update.check': 'Verificar atualizações…',
  'update.checkAfterFailure': 'Verificar atualizações… (a última tentativa falhou)',
  'update.checking': 'Verificando atualizações…',
  'update.downloading': 'Baixando atualização…',
  'update.ready': 'Atualização pronta',
  'update.available': 'Atualização disponível',
  'update.restartToInstall': 'Reiniciar para instalar a atualização',
  'update.downloadVersion': 'Baixar o Axon {version}…',
  'update.download': 'Baixar a atualização…',
  'localServer.cancel': 'Cancelar',
  'localServer.stop': 'Parar',
  'localServer.shutdown': 'Desligar o WSL',
  'localServer.apply': 'Aplicar limites',
  'localServer.stackTitle': 'Parar o servidor local?',
  'localServer.stackMessage': 'Isto para os contêineres do servidor Axon neste PC. Todos os que estão conectados são desconectados.',
  'localServer.wslTitle': 'Desligar o WSL?',
  'localServer.wslMessage': 'Isto desliga o WSL: TODAS as distribuições Linux e TODOS os contêineres deste PC são parados, não só o Axon, e o que não foi salvo neles é perdido.',
  'localServer.limitsTitle': 'Alterar os limites do servidor?',
  'localServer.limitsMessage': 'Isto altera os limites de memória e de CPU do servidor em execução. Se a memória ficar abaixo do que ele precisa, ele pode ser encerrado e reiniciado.',
};

const es: Catalog = {
  'tray.show': 'Mostrar Axon',
  'tray.hide': 'Ocultar',
  'tray.changeInstance': 'Cambiar de instancia',
  'tray.sourceCode': 'Código fuente (AGPL)',
  'tray.quit': 'Salir',
  'menu.edit': 'Editar',
  'menu.window': 'Ventana',
  'update.check': 'Buscar actualizaciones…',
  'update.checkAfterFailure': 'Buscar actualizaciones… (último intento fallido)',
  'update.checking': 'Buscando actualizaciones…',
  'update.downloading': 'Descargando actualización…',
  'update.ready': 'Actualización lista',
  'update.available': 'Actualización disponible',
  'update.restartToInstall': 'Reiniciar para instalar',
  'update.downloadVersion': 'Descargar Axon {version}…',
  'update.download': 'Descargar actualización…',
  'localServer.cancel': 'Cancelar',
  'localServer.stop': 'Detener',
  'localServer.shutdown': 'Apagar WSL',
  'localServer.apply': 'Aplicar límites',
  'localServer.stackTitle': '¿Detener el servidor local?',
  'localServer.stackMessage': 'Esto detiene los contenedores del servidor Axon en este PC. Todos los conectados serán desconectados.',
  'localServer.wslTitle': '¿Apagar WSL?',
  'localServer.wslMessage': 'Esto apaga WSL: TODAS las distribuciones Linux y TODOS los contenedores de este PC se detendrán, no solo Axon, y se perderá todo lo no guardado.',
  'localServer.limitsTitle': '¿Cambiar los límites del servidor?',
  'localServer.limitsMessage': 'Esto cambia los límites de memoria y CPU del servidor en ejecución. Si la memoria baja de lo necesario, el servidor puede cerrarse y reiniciarse.',
};

const fr: Catalog = {
  'tray.show': 'Afficher Axon',
  'tray.hide': 'Masquer',
  'tray.changeInstance': "Changer d'instance",
  'tray.sourceCode': 'Code source (AGPL)',
  'tray.quit': 'Quitter',
  'menu.edit': 'Édition',
  'menu.window': 'Fenêtre',
  'update.check': 'Rechercher des mises à jour…',
  'update.checkAfterFailure': 'Rechercher des mises à jour… (dernier échec)',
  'update.checking': 'Recherche de mises à jour…',
  'update.downloading': 'Téléchargement de la mise à jour…',
  'update.ready': 'Mise à jour prête',
  'update.available': 'Mise à jour disponible',
  'update.restartToInstall': 'Redémarrer pour installer',
  'update.downloadVersion': 'Télécharger Axon {version}…',
  'update.download': 'Télécharger la mise à jour…',
  'localServer.cancel': 'Annuler',
  'localServer.stop': 'Arrêter',
  'localServer.shutdown': 'Arrêter WSL',
  'localServer.apply': 'Appliquer les limites',
  'localServer.stackTitle': 'Arrêter le serveur local ?',
  'localServer.stackMessage': 'Cela arrête les conteneurs du serveur Axon sur ce PC. Toutes les personnes connectées seront déconnectées.',
  'localServer.wslTitle': 'Arrêter WSL ?',
  'localServer.wslMessage': 'Cela arrête WSL : TOUTES les distributions Linux et TOUS les conteneurs de ce PC seront arrêtés, pas seulement Axon, et le travail non enregistré sera perdu.',
  'localServer.limitsTitle': 'Modifier les limites du serveur ?',
  'localServer.limitsMessage': 'Cela modifie les limites de mémoire et de CPU du serveur actif. Si la mémoire descend sous le besoin du serveur, il peut être arrêté et redémarré.',
};

const it: Catalog = {
  'tray.show': 'Mostra Axon',
  'tray.hide': 'Nascondi',
  'tray.changeInstance': 'Cambia istanza',
  'tray.sourceCode': 'Codice sorgente (AGPL)',
  'tray.quit': 'Esci',
  'menu.edit': 'Modifica',
  'menu.window': 'Finestra',
  'update.check': 'Cerca aggiornamenti…',
  'update.checkAfterFailure': 'Cerca aggiornamenti… (ultimo tentativo fallito)',
  'update.checking': 'Ricerca aggiornamenti…',
  'update.downloading': 'Download aggiornamento…',
  'update.ready': 'Aggiornamento pronto',
  'update.available': 'Aggiornamento disponibile',
  'update.restartToInstall': 'Riavvia per installare',
  'update.downloadVersion': 'Scarica Axon {version}…',
  'update.download': "Scarica l'aggiornamento…",
  'localServer.cancel': 'Annulla',
  'localServer.stop': 'Arresta',
  'localServer.shutdown': 'Spegni WSL',
  'localServer.apply': 'Applica limiti',
  'localServer.stackTitle': 'Arrestare il server locale?',
  'localServer.stackMessage': 'Questo arresta i container del server Axon su questo PC. Tutti gli utenti connessi verranno disconnessi.',
  'localServer.wslTitle': 'Spegnere WSL?',
  'localServer.wslMessage': 'Questo spegne WSL: TUTTE le distribuzioni Linux e TUTTI i container su questo PC si arresteranno, non solo Axon, e il lavoro non salvato andrà perso.',
  'localServer.limitsTitle': 'Modificare i limiti del server?',
  'localServer.limitsMessage': 'Questo modifica i limiti di memoria e CPU del server in esecuzione. Se la memoria scende sotto il necessario, il server può essere terminato e riavviato.',
};

const ja: Catalog = {
  'tray.show': 'Axon を表示',
  'tray.hide': '隠す',
  'tray.changeInstance': 'インスタンスを変更',
  'tray.sourceCode': 'ソースコード (AGPL)',
  'tray.quit': '終了',
  'menu.edit': '編集',
  'menu.window': 'ウィンドウ',
  'update.check': 'アップデートを確認…',
  'update.checkAfterFailure': 'アップデートを確認…（前回の確認に失敗）',
  'update.checking': 'アップデートを確認中…',
  'update.downloading': 'アップデートをダウンロード中…',
  'update.ready': 'アップデートの準備完了',
  'update.available': 'アップデートが利用可能',
  'update.restartToInstall': '再起動してインストール',
  'update.downloadVersion': 'Axon {version} をダウンロード…',
  'update.download': 'アップデートをダウンロード…',
  'localServer.cancel': 'キャンセル',
  'localServer.stop': '停止',
  'localServer.shutdown': 'WSL を終了',
  'localServer.apply': '上限を適用',
  'localServer.stackTitle': 'ローカルサーバーを停止しますか？',
  'localServer.stackMessage': 'この PC 上の Axon サーバーのコンテナを停止します。接続中の全員が切断されます。',
  'localServer.wslTitle': 'WSL を終了しますか？',
  'localServer.wslMessage': 'WSL を終了します。Axon だけでなくこの PC 上のすべての Linux ディストリビューションとコンテナが停止し、未保存のデータは失われます。',
  'localServer.limitsTitle': 'サーバー上限を変更しますか？',
  'localServer.limitsMessage': '稼働中サーバーのメモリと CPU 上限を変更します。必要量よりメモリを減らすと強制終了・再起動される場合があります。',
};

const ko: Catalog = {
  'tray.show': 'Axon 표시',
  'tray.hide': '숨기기',
  'tray.changeInstance': '인스턴스 변경',
  'tray.sourceCode': '소스 코드 (AGPL)',
  'tray.quit': '종료',
  'menu.edit': '편집',
  'menu.window': '창',
  'update.check': '업데이트 확인…',
  'update.checkAfterFailure': '업데이트 확인… (마지막 시도 실패)',
  'update.checking': '업데이트 확인 중…',
  'update.downloading': '업데이트 다운로드 중…',
  'update.ready': '업데이트 준비됨',
  'update.available': '업데이트 사용 가능',
  'update.restartToInstall': '재시작하여 업데이트 설치',
  'update.downloadVersion': 'Axon {version} 다운로드…',
  'update.download': '업데이트 다운로드…',
  'localServer.cancel': '취소',
  'localServer.stop': '중지',
  'localServer.shutdown': 'WSL 종료',
  'localServer.apply': '제한 적용',
  'localServer.stackTitle': '로컬 서버를 중지할까요?',
  'localServer.stackMessage': '이 PC의 Axon 서버 컨테이너를 중지합니다. 연결된 모든 사용자가 끊어집니다.',
  'localServer.wslTitle': 'WSL을 종료할까요?',
  'localServer.wslMessage': 'WSL을 종료합니다. Axon뿐 아니라 이 PC의 모든 Linux 배포판과 컨테이너가 중지되며 저장하지 않은 작업이 손실됩니다.',
  'localServer.limitsTitle': '서버 제한을 변경할까요?',
  'localServer.limitsMessage': '실행 중인 서버의 메모리와 CPU 제한을 변경합니다. 필요한 양보다 메모리를 낮추면 서버가 종료 후 재시작될 수 있습니다.',
};

export const DESKTOP_CATALOGS: Record<DesktopLanguage, Catalog> = {
  en,
  'pt-BR': ptBR,
  es,
  fr,
  de,
  it,
  ja,
  ko,
  ru,
  zh,
};

export function isDesktopLanguage(value: unknown): value is DesktopLanguage {
  return typeof value === 'string' && (DESKTOP_LANGUAGES as readonly string[]).includes(value);
}

function baseOf(tag: string): string {
  return tag.trim().toLowerCase().split('-')[0] ?? '';
}

/**
 * `de-AT` becomes `de`, `pt-PT` becomes `pt-BR` (the shipped language with the
 * same base); anything not shipped is null. Same rule as the web client.
 */
function baseLanguage(tag: string): DesktopLanguage | null {
  const wanted = tag.trim().toLowerCase();
  if (!wanted) return null;
  const exact = DESKTOP_LANGUAGES.find((l) => l.toLowerCase() === wanted);
  if (exact) return exact;
  const base = baseOf(wanted);
  return DESKTOP_LANGUAGES.find((l) => baseOf(l) === base) ?? null;
}

/**
 * Stored renderer choice first, then the OS locale, then English.
 */
export function resolveDesktopLanguage(stored: string | null, appLocale: string): DesktopLanguage {
  if (isDesktopLanguage(stored)) return stored;
  return baseLanguage(appLocale) ?? 'en';
}

export function translateDesktop(
  language: DesktopLanguage,
  key: DesktopStringKey,
  values?: Record<string, string>,
): string {
  const text = DESKTOP_CATALOGS[language][key];
  if (!values) return text;
  return text.replace(/\{(\w+)\}/g, (match, name: string) => values[name] ?? match);
}

// ---------------------------------------------------------------------------
// Persistence: one JSON file next to instance-url.json.
// ---------------------------------------------------------------------------

export function getLanguagePath(): string {
  return path.join(app.getPath('userData'), 'language.json');
}

export function loadStoredLanguage(): DesktopLanguage | null {
  try {
    const data = JSON.parse(fs.readFileSync(getLanguagePath(), 'utf-8')) as { language?: unknown };
    return isDesktopLanguage(data.language) ? data.language : null;
  } catch {
    return null;
  }
}

export function saveStoredLanguage(language: DesktopLanguage): void {
  fs.writeFileSync(getLanguagePath(), JSON.stringify({ language }));
}

/** The language for the current process: stored choice, else OS locale, else English. */
export function getDesktopLanguage(): DesktopLanguage {
  return resolveDesktopLanguage(loadStoredLanguage(), app.getLocale());
}
