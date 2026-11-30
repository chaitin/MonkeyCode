// [INPUT]: 读取桌面端传入的规范语言标签。
// [OUTPUT]: 提供浏览器授权回调页的十语词表与简中回退。
// [POS]: identity 只翻译本机回调页；授权服务器返回的错误原因按原文显示。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package identity

var loginTexts = map[string]loginPageText{
	"zh-CN": {
		lang:         "zh-CN",
		successTitle: "授权完成",
		successBody:  "请回到百智办公继续登录，完成后可以关闭此页面。",
		desktopBody:  "请在浏览器弹出的提示中确认打开桌面应用。",
		openDesktop:  "打开百智办公",
		desktopHint:  "没有弹出提示？点击上方按钮，或手动返回应用。",
		errorTitle:   "登录失败",
		retryHint:    "请回到百智办公重新登录。",
	},
	"en-US": {
		lang:         "en-US",
		successTitle: "Authorization complete",
		successBody:  "Return to MonkeyAI to finish signing in. You can then close this tab.",
		desktopBody:  "Choose “Open MonkeyAI” in your browser’s prompt to continue in the app.",
		openDesktop:  "Open MonkeyAI",
		desktopHint:  "No prompt? Click the button above, or open MonkeyAI manually.",
		errorTitle:   "Sign-in failed",
		retryHint:    "Return to MonkeyAI and try signing in again.",
	},
	"zh-TW": {
		lang:         "zh-TW",
		successTitle: "授權完成",
		successBody:  "請返回百智办公完成登入，之後即可關閉這個分頁。",
		desktopBody:  "請在瀏覽器的提示中選擇開啟桌面應用程式。",
		openDesktop:  "開啟百智办公",
		desktopHint:  "沒有看到提示？請按上方按鈕，或自行返回應用程式。",
		errorTitle:   "登入失敗",
		retryHint:    "請返回百智办公，再試著登入一次。",
	},
	"ja-JP": {
		lang:         "ja-JP",
		successTitle: "認証が完了しました",
		successBody:  "MonkeyAI に戻ってログインを完了してください。その後、このタブを閉じられます。",
		desktopBody:  "ブラウザーの確認画面でアプリを開くと、MonkeyAI に戻ります。",
		openDesktop:  "MonkeyAI を開く",
		desktopHint:  "確認画面が表示されない場合は、上のボタンを押すか、MonkeyAI に戻ってください。",
		errorTitle:   "ログインできませんでした",
		retryHint:    "MonkeyAI に戻って、もう一度ログインしてください。",
	},
	"ko-KR": {
		lang:         "ko-KR",
		successTitle: "인증 완료",
		successBody:  "MonkeyAI로 돌아가 로그인을 완료하세요. 완료한 후에는 이 탭을 닫아도 됩니다.",
		desktopBody:  "브라우저에 안내가 표시되면 데스크톱 앱 열기를 선택하세요.",
		openDesktop:  "MonkeyAI 열기",
		desktopHint:  "안내가 표시되지 않으면 위 버튼을 누르거나 직접 MonkeyAI로 돌아가세요.",
		errorTitle:   "로그인 실패",
		retryHint:    "MonkeyAI로 돌아가 다시 로그인하세요.",
	},
	"es-419": {
		lang:         "es-419",
		successTitle: "Autorización completada",
		successBody:  "Vuelve a MonkeyAI para terminar de iniciar sesión. Después puedes cerrar esta pestaña.",
		desktopBody:  "Cuando el navegador te lo pregunte, elige abrir la aplicación de escritorio para continuar.",
		openDesktop:  "Abrir MonkeyAI",
		desktopHint:  "¿No aparece el aviso? Usa el botón de arriba o abre MonkeyAI manualmente.",
		errorTitle:   "No se pudo iniciar sesión",
		retryHint:    "Vuelve a MonkeyAI e intenta iniciar sesión de nuevo.",
	},
	"fr-FR": {
		lang:         "fr-FR",
		successTitle: "Autorisation accordée",
		successBody:  "Revenez dans MonkeyAI pour terminer la connexion. Vous pourrez ensuite fermer cet onglet.",
		desktopBody:  "Lorsque votre navigateur vous le propose, ouvrez l’application de bureau pour continuer.",
		openDesktop:  "Ouvrir MonkeyAI",
		desktopHint:  "Aucune invite ? Cliquez sur le bouton ci-dessus ou ouvrez MonkeyAI vous-même.",
		errorTitle:   "Échec de la connexion",
		retryHint:    "Revenez dans MonkeyAI et réessayez de vous connecter.",
	},
	"de-DE": {
		lang:         "de-DE",
		successTitle: "Autorisierung abgeschlossen",
		successBody:  "Kehre zu MonkeyAI zurück, um die Anmeldung abzuschließen. Danach kannst du diesen Tab schließen.",
		desktopBody:  "Bestätige im Browser, dass du die Desktop-App öffnen möchtest.",
		openDesktop:  "MonkeyAI öffnen",
		desktopHint:  "Kein Dialog zu sehen? Klicke auf die Schaltfläche oben oder öffne MonkeyAI selbst.",
		errorTitle:   "Anmeldung fehlgeschlagen",
		retryHint:    "Kehre zu MonkeyAI zurück und melde dich erneut an.",
	},
	"ru-RU": {
		lang:         "ru-RU",
		successTitle: "Доступ разрешён",
		successBody:  "Вернитесь в MonkeyAI, чтобы завершить вход. Затем эту вкладку можно закрыть.",
		desktopBody:  "Когда браузер запросит подтверждение, разрешите открыть приложение.",
		openDesktop:  "Открыть MonkeyAI",
		desktopHint:  "Запрос не появился? Нажмите кнопку выше или откройте MonkeyAI вручную.",
		errorTitle:   "Не удалось войти",
		retryHint:    "Вернитесь в MonkeyAI и попробуйте войти ещё раз.",
	},
	"ar": {
		lang:         "ar",
		successTitle: "اكتمل التفويض",
		successBody:  "عُد إلى MonkeyAI لإكمال تسجيل الدخول. يمكنك بعد ذلك إغلاق علامة التبويب هذه.",
		desktopBody:  "عندما يطلب المتصفح تأكيدًا، اختر فتح تطبيق سطح المكتب للمتابعة.",
		openDesktop:  "فتح MonkeyAI",
		desktopHint:  "لم تظهر رسالة تأكيد؟ اضغط على الزر أعلاه أو افتح MonkeyAI يدويًا.",
		errorTitle:   "تعذّر تسجيل الدخول",
		retryHint:    "عُد إلى MonkeyAI وحاول تسجيل الدخول مجددًا.",
	},
}

func loginPages(lang string) loginPageText {
	if text, ok := loginTexts[lang]; ok {
		return text
	}
	return loginTexts["zh-CN"]
}
