/**
 * [INPUT]: 依赖宿主的桌面语言、默认产品名和更新版本号。
 * [OUTPUT]: 提供十语原生更新通知与数据位置变更期间的安装指引。
 * [POS]: 更新宿主在发出系统通知或打开托盘提示时取词，渲染窗口关闭后仍可使用。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { Locale } from './locale'

interface NativeUpdateCopy {
  title(name: string): string
  available(version: string): string
  downloaded(version: string): string
  locationChange: string
  installAfterChange: string
  ok: string
}

export const updateCopy: Record<Locale, NativeUpdateCopy> = {
  'zh-CN': {
    title: name => `${name}更新`,
    available: version => `${version} 已发布。打开应用查看更新内容。`,
    downloaded: version => `${version} 已下载。打开应用即可选择重启并安装。`,
    locationChange: '数据存储位置将在下次启动时更改',
    installAfterChange: '请在更改完成后再安装更新。',
    ok: '好',
  },
  'en-US': {
    title: name => `${name} update`,
    available: version => `Version ${version} is available. Open the app to see what’s new.`,
    downloaded: version => `Version ${version} has been downloaded. Open the app to restart and install it.`,
    locationChange: 'The data location will change the next time the app starts',
    installAfterChange: 'Install the update after the data location has changed.',
    ok: 'OK',
  },
  'zh-TW': {
    title: name => `${name}更新`,
    available: version => `${version} 已推出。開啟應用程式以查看更新內容。`,
    downloaded: version => `${version} 已下載。開啟應用程式即可選擇重新啟動並安裝。`,
    locationChange: '下次啟動時將變更資料儲存位置',
    installAfterChange: '請等候資料儲存位置變更完成，再安裝更新。',
    ok: '好',
  },
  'ja-JP': {
    title: name => `${name} のアップデート`,
    available: version => `バージョン ${version} が公開されました。更新内容はアプリで確認できます。`,
    downloaded: version => `バージョン ${version} のダウンロードが完了しました。アプリを開くと、再起動してインストールできます。`,
    locationChange: '次回の起動時にデータの保存先が変わります',
    installAfterChange: '保存先の変更が完了してから、更新をインストールしてください。',
    ok: 'OK',
  },
  'ko-KR': {
    title: name => `${name} 업데이트`,
    available: version => `새 버전 ${version}이 나왔습니다. 앱을 열어 변경 사항을 확인하세요.`,
    downloaded: version => `버전 ${version} 다운로드를 마쳤습니다. 앱을 열고 다시 시작해 설치할 수 있습니다.`,
    locationChange: '다음 실행 시 데이터 저장 위치가 변경됩니다',
    installAfterChange: '저장 위치가 변경된 후 업데이트를 설치하세요.',
    ok: '확인',
  },
  'es-419': {
    title: name => `Actualización de ${name}`,
    available: version => `La versión ${version} ya está disponible. Abre la aplicación para ver las novedades.`,
    downloaded: version => `La versión ${version} ya se descargó. Abre la aplicación para reiniciarla e instalar la actualización.`,
    locationChange: 'La ubicación de los datos cambiará la próxima vez que abras la aplicación',
    installAfterChange: 'Instala la actualización cuando termine el cambio de ubicación.',
    ok: 'Aceptar',
  },
  'fr-FR': {
    title: name => `Mise à jour de ${name}`,
    available: version => `La version ${version} est disponible. Ouvrez l’application pour découvrir les nouveautés.`,
    downloaded: version => `La version ${version} a été téléchargée. Ouvrez l’application pour la redémarrer et installer la mise à jour.`,
    locationChange: 'L’emplacement des données changera au prochain démarrage',
    installAfterChange: 'Installez la mise à jour une fois le changement d’emplacement terminé.',
    ok: 'OK',
  },
  'de-DE': {
    title: name => `Update für ${name}`,
    available: version => `Version ${version} ist verfügbar. Öffnen Sie die App, um die Neuerungen anzusehen.`,
    downloaded: version => `Version ${version} wurde heruntergeladen. Öffnen Sie die App, um sie neu zu starten und das Update zu installieren.`,
    locationChange: 'Der Speicherort der Daten ändert sich beim nächsten Start',
    installAfterChange: 'Installieren Sie das Update, sobald der Speicherort geändert wurde.',
    ok: 'OK',
  },
  'ru-RU': {
    title: name => `Обновление ${name}`,
    available: version => `Доступна версия ${version}. Откройте приложение, чтобы узнать, что изменилось.`,
    downloaded: version => `Версия ${version} скачана. Откройте приложение, чтобы перезапустить его и установить обновление.`,
    locationChange: 'При следующем запуске изменится папка для хранения данных',
    installAfterChange: 'Установите обновление после смены папки.',
    ok: 'ОК',
  },
  'ar': {
    title: name => `تحديث ${name}`,
    available: version => `يتوفر الإصدار \u2066${version}\u2069. افتح التطبيق للاطلاع على الجديد.`,
    downloaded: version => `اكتمل تنزيل الإصدار \u2066${version}\u2069. افتح التطبيق لإعادة تشغيله وتثبيت التحديث.`,
    locationChange: 'سيتغير موقع تخزين البيانات عند تشغيل التطبيق في المرة القادمة',
    installAfterChange: 'ثبّت التحديث بعد اكتمال تغيير موقع التخزين.',
    ok: 'موافق',
  },
}
