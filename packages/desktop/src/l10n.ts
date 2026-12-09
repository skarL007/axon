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

export type DesktopLanguage = 'en' | 'ru' | 'de' | 'zh' | 'pt-BR';

const DESKTOP_LANGUAGES: readonly DesktopLanguage[] = ['en', 'ru', 'de', 'zh', 'pt-BR'];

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

export const DESKTOP_CATALOGS: Record<DesktopLanguage, Catalog> = { en, ru, de, zh, 'pt-BR': ptBR };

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
