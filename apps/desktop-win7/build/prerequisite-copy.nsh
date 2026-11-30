; [INPUT]: 由共享安装语言宏传入 NSIS 语言 ID，运行时解析品牌名和诊断值。
; [OUTPUT]: 定义兼容版的系统和 PowerShell 检查、退出原因及诊断日志入口的十语 LangString。
; [POS]: 只在 Windows 安装器编译时展开，系统选定的安装语言决定实际显示文本。
; [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md

!macro MonkeyAICheck_en LANGUAGE
  LangString MonkeyAICheckX64Required ${LANGUAGE} "This installer requires x64 Windows."
  LangString MonkeyAICheckVersionRequired ${LANGUAGE} "Windows 7 SP1 or later is required."
  LangString MonkeyAICheckInstallSP1 ${LANGUAGE} "Install Windows 7 Service Pack 1 before continuing."
  LangString MonkeyAICheckDllUpdate ${LANGUAGE} "Windows is missing a required DLL loading update. On Windows 7 SP1 x64, install KB3063858 or an equivalent update, then restart your computer."
  LangString MonkeyAICheckShellMissing ${LANGUAGE} "Windows PowerShell could not be found. Repair this Windows component and try again."
  LangString MonkeyAICheckShellStart ${LANGUAGE} "Windows PowerShell could not start. Check that the component works, that you have permission to run it, and whether it was blocked."
  LangString MonkeyAICheckShellTimeout ${LANGUAGE} "The PowerShell check timed out after 45 seconds. Try again and review the diagnostic log."
  LangString MonkeyAICheckShellVersion ${LANGUAGE} "Windows PowerShell 2.0 or later is required. Windows 7 SP1 includes a compatible version. Repair the Windows PowerShell component."
  LangString MonkeyAICheckShellArch ${LANGUAGE} "The PowerShell process is not 64-bit. Keep the diagnostic log so the system path and installer check can be investigated."
  LangString MonkeyAICheckShellFailed ${LANGUAGE} "The PowerShell check failed with exit code $MonkeyAiPowerShellExit. Keep the diagnostic log for troubleshooting."
  LangString MonkeyAICheckShellInvalid ${LANGUAGE} "The PowerShell check did not return a valid result. Keep the diagnostic log for troubleshooting."
  LangString MonkeyAICheckFailed ${LANGUAGE} "Setup cannot continue because the following checks failed:"
  LangString MonkeyAICheckLogLabel ${LANGUAGE} "Diagnostic log:"
!macroend

!macro MonkeyAICheck_zh LANGUAGE
  LangString MonkeyAICheckX64Required ${LANGUAGE} "需要 x64 Windows。"
  LangString MonkeyAICheckVersionRequired ${LANGUAGE} "需要 Windows 7 SP1 或更新版本。"
  LangString MonkeyAICheckInstallSP1 ${LANGUAGE} "请先安装 Windows 7 Service Pack 1。"
  LangString MonkeyAICheckDllUpdate ${LANGUAGE} "系统缺少 DLL 加载更新。请在 Windows 7 SP1 x64 上安装 KB3063858 或提供相同功能的更新，然后重启电脑。"
  LangString MonkeyAICheckShellMissing ${LANGUAGE} "找不到 Windows PowerShell。请修复该系统组件后重试。"
  LangString MonkeyAICheckShellStart ${LANGUAGE} "无法启动 Windows PowerShell。请检查系统组件、执行权限和拦截记录。"
  LangString MonkeyAICheckShellTimeout ${LANGUAGE} "PowerShell 检测在 45 秒内没有返回结果。请重试并查看检测日志。"
  LangString MonkeyAICheckShellVersion ${LANGUAGE} "需要 Windows PowerShell 2.0 或更高版本。Windows 7 SP1 自带的版本即可，请修复 Windows PowerShell 组件。"
  LangString MonkeyAICheckShellArch ${LANGUAGE} "启动的 PowerShell 不是 64 位。请保留检测日志，以便排查系统路径和安装程序的检测过程。"
  LangString MonkeyAICheckShellFailed ${LANGUAGE} "PowerShell 检测失败，退出码为 $MonkeyAiPowerShellExit。请保留检测日志以便排查。"
  LangString MonkeyAICheckShellInvalid ${LANGUAGE} "PowerShell 检测未返回有效结果。请保留检测日志以便排查。"
  LangString MonkeyAICheckFailed ${LANGUAGE} "以下安装前检查未通过："
  LangString MonkeyAICheckLogLabel ${LANGUAGE} "检测日志："
!macroend

!macro MonkeyAICheck_tw LANGUAGE
  LangString MonkeyAICheckX64Required ${LANGUAGE} "安裝程式需要 x64 版 Windows。"
  LangString MonkeyAICheckVersionRequired ${LANGUAGE} "需要 Windows 7 SP1 或更新版本。"
  LangString MonkeyAICheckInstallSP1 ${LANGUAGE} "請先安裝 Windows 7 Service Pack 1。"
  LangString MonkeyAICheckDllUpdate ${LANGUAGE} "Windows 缺少載入 DLL 所需的更新。請在 Windows 7 SP1 x64 上安裝 KB3063858 或具有相同功能的更新，然後重新啟動電腦。"
  LangString MonkeyAICheckShellMissing ${LANGUAGE} "找不到 Windows PowerShell。請修復此 Windows 元件後再試一次。"
  LangString MonkeyAICheckShellStart ${LANGUAGE} "無法啟動 Windows PowerShell。請檢查元件是否正常、是否有執行權限，以及系統是否封鎖了程式。"
  LangString MonkeyAICheckShellTimeout ${LANGUAGE} "PowerShell 檢查在 45 秒內未收到回應。請再試一次，並查看診斷記錄檔。"
  LangString MonkeyAICheckShellVersion ${LANGUAGE} "需要 Windows PowerShell 2.0 或更新版本。Windows 7 SP1 隨附的版本即可，請修復 Windows PowerShell 元件。"
  LangString MonkeyAICheckShellArch ${LANGUAGE} "啟動的 PowerShell 並非 64 位元。請保留診斷記錄檔，以便檢查系統路徑和安裝程式的檢查結果。"
  LangString MonkeyAICheckShellFailed ${LANGUAGE} "PowerShell 檢查失敗，結束代碼為 $MonkeyAiPowerShellExit。請保留診斷記錄檔，以便釐清原因。"
  LangString MonkeyAICheckShellInvalid ${LANGUAGE} "PowerShell 檢查未傳回有效結果。請保留診斷記錄檔，以便釐清原因。"
  LangString MonkeyAICheckFailed ${LANGUAGE} "以下安裝前檢查未通過："
  LangString MonkeyAICheckLogLabel ${LANGUAGE} "診斷記錄檔："
!macroend

!macro MonkeyAICheck_ja LANGUAGE
  LangString MonkeyAICheckX64Required ${LANGUAGE} "x64 版の Windows が必要です。"
  LangString MonkeyAICheckVersionRequired ${LANGUAGE} "Windows 7 SP1 以降が必要です。"
  LangString MonkeyAICheckInstallSP1 ${LANGUAGE} "先に Windows 7 Service Pack 1 をインストールしてください。"
  LangString MonkeyAICheckDllUpdate ${LANGUAGE} "DLL の読み込みに必要な Windows の更新プログラムが見つかりません。Windows 7 SP1 x64 では KB3063858 または同等の更新プログラムをインストールし、PC を再起動してください。"
  LangString MonkeyAICheckShellMissing ${LANGUAGE} "Windows PowerShell が見つかりません。この Windows コンポーネントを修復してから、もう一度お試しください。"
  LangString MonkeyAICheckShellStart ${LANGUAGE} "Windows PowerShell を起動できません。コンポーネントの状態、実行権限、実行がブロックされていないかを確認してください。"
  LangString MonkeyAICheckShellTimeout ${LANGUAGE} "PowerShell の確認処理が 45 秒以内に応答しませんでした。もう一度試し、診断ログを確認してください。"
  LangString MonkeyAICheckShellVersion ${LANGUAGE} "Windows PowerShell 2.0 以降が必要です。Windows 7 SP1 には対応バージョンが付属しています。Windows PowerShell を修復してください。"
  LangString MonkeyAICheckShellArch ${LANGUAGE} "起動した PowerShell は 64 ビット版ではありません。システムのパスとインストーラーの確認処理を調査できるよう、診断ログを保管してください。"
  LangString MonkeyAICheckShellFailed ${LANGUAGE} "PowerShell の確認処理に失敗しました（終了コード：$MonkeyAiPowerShellExit）。原因を調査できるよう、診断ログを保管してください。"
  LangString MonkeyAICheckShellInvalid ${LANGUAGE} "PowerShell の確認処理で有効な結果が得られませんでした。原因を調査できるよう、診断ログを保管してください。"
  LangString MonkeyAICheckFailed ${LANGUAGE} "次の要件を満たしていないため、インストールを続行できません。"
  LangString MonkeyAICheckLogLabel ${LANGUAGE} "診断ログ："
!macroend

!macro MonkeyAICheck_ko LANGUAGE
  LangString MonkeyAICheckX64Required ${LANGUAGE} "x64 버전의 Windows가 필요합니다."
  LangString MonkeyAICheckVersionRequired ${LANGUAGE} "Windows 7 SP1 이상이 필요합니다."
  LangString MonkeyAICheckInstallSP1 ${LANGUAGE} "먼저 Windows 7 서비스 팩 1을 설치해 주세요."
  LangString MonkeyAICheckDllUpdate ${LANGUAGE} "DLL을 불러오는 데 필요한 Windows 업데이트가 없습니다. Windows 7 SP1 x64에서 KB3063858 또는 같은 기능을 제공하는 업데이트를 설치한 후 컴퓨터를 다시 시작해 주세요."
  LangString MonkeyAICheckShellMissing ${LANGUAGE} "Windows PowerShell을 찾을 수 없습니다. 이 Windows 구성 요소를 복구한 후 다시 시도해 주세요."
  LangString MonkeyAICheckShellStart ${LANGUAGE} "Windows PowerShell을 시작할 수 없습니다. 구성 요소와 실행 권한을 확인하고 실행이 차단되었는지 확인해 주세요."
  LangString MonkeyAICheckShellTimeout ${LANGUAGE} "PowerShell 검사에서 45초 동안 응답이 없었습니다. 다시 시도하고 진단 로그를 확인해 주세요."
  LangString MonkeyAICheckShellVersion ${LANGUAGE} "Windows PowerShell 2.0 이상이 필요합니다. Windows 7 SP1에 포함된 버전을 사용할 수 있습니다. Windows PowerShell 구성 요소를 복구해 주세요."
  LangString MonkeyAICheckShellArch ${LANGUAGE} "실행된 PowerShell이 64비트 버전이 아닙니다. 시스템 경로와 설치 프로그램의 검사 과정을 확인할 수 있도록 진단 로그를 보관해 주세요."
  LangString MonkeyAICheckShellFailed ${LANGUAGE} "PowerShell 검사에 실패했습니다(종료 코드: $MonkeyAiPowerShellExit). 원인을 확인할 수 있도록 진단 로그를 보관해 주세요."
  LangString MonkeyAICheckShellInvalid ${LANGUAGE} "PowerShell 검사에서 유효한 결과를 받지 못했습니다. 원인을 확인할 수 있도록 진단 로그를 보관해 주세요."
  LangString MonkeyAICheckFailed ${LANGUAGE} "다음 설치 전 검사를 통과하지 못했습니다."
  LangString MonkeyAICheckLogLabel ${LANGUAGE} "진단 로그:"
!macroend

!macro MonkeyAICheck_es LANGUAGE
  LangString MonkeyAICheckX64Required ${LANGUAGE} "Se necesita la versión x64 de Windows."
  LangString MonkeyAICheckVersionRequired ${LANGUAGE} "Se necesita Windows 7 SP1 o una versión posterior."
  LangString MonkeyAICheckInstallSP1 ${LANGUAGE} "Primero instala Windows 7 Service Pack 1."
  LangString MonkeyAICheckDllUpdate ${LANGUAGE} "Falta una actualización de Windows necesaria para cargar archivos DLL. En Windows 7 SP1 x64, instala KB3063858 o una actualización equivalente y reinicia el equipo."
  LangString MonkeyAICheckShellMissing ${LANGUAGE} "No se encontró Windows PowerShell. Repara este componente de Windows y vuelve a intentarlo."
  LangString MonkeyAICheckShellStart ${LANGUAGE} "No se pudo iniciar Windows PowerShell. Revisa el estado del componente, los permisos de ejecución y si se bloqueó su inicio."
  LangString MonkeyAICheckShellTimeout ${LANGUAGE} "La comprobación de PowerShell no respondió en 45 segundos. Vuelve a intentarlo y revisa el registro de diagnóstico."
  LangString MonkeyAICheckShellVersion ${LANGUAGE} "Se necesita Windows PowerShell 2.0 o una versión posterior. Windows 7 SP1 incluye una versión compatible. Repara el componente Windows PowerShell."
  LangString MonkeyAICheckShellArch ${LANGUAGE} "El proceso de PowerShell que se inició no es de 64 bits. Guarda el registro de diagnóstico para poder revisar la ruta del sistema y la comprobación del instalador."
  LangString MonkeyAICheckShellFailed ${LANGUAGE} "La comprobación de PowerShell falló con el código de salida $MonkeyAiPowerShellExit. Guarda el registro de diagnóstico para investigar la causa."
  LangString MonkeyAICheckShellInvalid ${LANGUAGE} "La comprobación de PowerShell no devolvió un resultado válido. Guarda el registro de diagnóstico para investigar la causa."
  LangString MonkeyAICheckFailed ${LANGUAGE} "La instalación no puede continuar porque fallaron las siguientes comprobaciones:"
  LangString MonkeyAICheckLogLabel ${LANGUAGE} "Registro de diagnóstico:"
!macroend

!macro MonkeyAICheck_fr LANGUAGE
  LangString MonkeyAICheckX64Required ${LANGUAGE} "Une version x64 de Windows est nécessaire."
  LangString MonkeyAICheckVersionRequired ${LANGUAGE} "Windows 7 SP1 ou une version ultérieure est nécessaire."
  LangString MonkeyAICheckInstallSP1 ${LANGUAGE} "Installez d’abord le Service Pack 1 de Windows 7."
  LangString MonkeyAICheckDllUpdate ${LANGUAGE} "Il manque une mise à jour de Windows nécessaire au chargement des DLL. Sous Windows 7 SP1 x64, installez KB3063858 ou une mise à jour équivalente, puis redémarrez l’ordinateur."
  LangString MonkeyAICheckShellMissing ${LANGUAGE} "Windows PowerShell est introuvable. Réparez ce composant de Windows, puis réessayez."
  LangString MonkeyAICheckShellStart ${LANGUAGE} "Impossible de démarrer Windows PowerShell. Vérifiez l’état du composant, les autorisations d’exécution et les éventuels blocages."
  LangString MonkeyAICheckShellTimeout ${LANGUAGE} "La vérification de PowerShell n’a pas abouti dans le délai de 45 secondes. Réessayez et consultez le journal de diagnostic."
  LangString MonkeyAICheckShellVersion ${LANGUAGE} "Windows PowerShell 2.0 ou une version ultérieure est nécessaire. Windows 7 SP1 inclut une version compatible. Réparez le composant Windows PowerShell."
  LangString MonkeyAICheckShellArch ${LANGUAGE} "Le processus PowerShell lancé n’est pas en 64 bits. Conservez le journal de diagnostic pour permettre la vérification du chemin système et du contrôle effectué par le programme d’installation."
  LangString MonkeyAICheckShellFailed ${LANGUAGE} "La vérification de PowerShell a échoué avec le code de sortie $MonkeyAiPowerShellExit. Conservez le journal de diagnostic pour en rechercher la cause."
  LangString MonkeyAICheckShellInvalid ${LANGUAGE} "La vérification de PowerShell n’a renvoyé aucun résultat valide. Conservez le journal de diagnostic pour en rechercher la cause."
  LangString MonkeyAICheckFailed ${LANGUAGE} "Les vérifications suivantes ont échoué. L’installation ne peut pas continuer."
  LangString MonkeyAICheckLogLabel ${LANGUAGE} "Journal de diagnostic :"
!macroend

!macro MonkeyAICheck_de LANGUAGE
  LangString MonkeyAICheckX64Required ${LANGUAGE} "Eine x64-Version von Windows ist erforderlich."
  LangString MonkeyAICheckVersionRequired ${LANGUAGE} "Windows 7 SP1 oder höher ist erforderlich."
  LangString MonkeyAICheckInstallSP1 ${LANGUAGE} "Installieren Sie zuerst das Service Pack 1 für Windows 7."
  LangString MonkeyAICheckDllUpdate ${LANGUAGE} "Ein Windows-Update zum Laden von DLLs fehlt. Installieren Sie unter Windows 7 SP1 x64 das Update KB3063858 oder ein gleichwertiges Update und starten Sie den Computer neu."
  LangString MonkeyAICheckShellMissing ${LANGUAGE} "Windows PowerShell wurde nicht gefunden. Reparieren Sie diese Windows-Komponente und versuchen Sie es erneut."
  LangString MonkeyAICheckShellStart ${LANGUAGE} "Windows PowerShell konnte nicht gestartet werden. Prüfen Sie den Zustand der Komponente, die Ausführungsberechtigungen und mögliche Ausführungssperren."
  LangString MonkeyAICheckShellTimeout ${LANGUAGE} "Die PowerShell-Prüfung hat innerhalb von 45 Sekunden kein Ergebnis geliefert. Versuchen Sie es erneut und prüfen Sie das Diagnoseprotokoll."
  LangString MonkeyAICheckShellVersion ${LANGUAGE} "Windows PowerShell 2.0 oder höher ist erforderlich. Windows 7 SP1 enthält eine geeignete Version. Reparieren Sie die Windows PowerShell-Komponente."
  LangString MonkeyAICheckShellArch ${LANGUAGE} "Der gestartete PowerShell-Prozess ist kein 64-Bit-Prozess. Bewahren Sie das Diagnoseprotokoll auf, damit sich der Systempfad und die Prüfung des Installationsprogramms untersuchen lassen."
  LangString MonkeyAICheckShellFailed ${LANGUAGE} "Die PowerShell-Prüfung ist mit Exitcode $MonkeyAiPowerShellExit fehlgeschlagen. Bewahren Sie das Diagnoseprotokoll zur Fehlersuche auf."
  LangString MonkeyAICheckShellInvalid ${LANGUAGE} "Die PowerShell-Prüfung hat kein gültiges Ergebnis geliefert. Bewahren Sie das Diagnoseprotokoll zur Fehlersuche auf."
  LangString MonkeyAICheckFailed ${LANGUAGE} "Die Installation kann nicht fortgesetzt werden. Folgende Prüfungen sind fehlgeschlagen:"
  LangString MonkeyAICheckLogLabel ${LANGUAGE} "Diagnoseprotokoll:"
!macroend

!macro MonkeyAICheck_ru LANGUAGE
  LangString MonkeyAICheckX64Required ${LANGUAGE} "Требуется версия Windows для платформы x64."
  LangString MonkeyAICheckVersionRequired ${LANGUAGE} "Требуется Windows 7 SP1 или более поздняя версия."
  LangString MonkeyAICheckInstallSP1 ${LANGUAGE} "Сначала установите пакет обновления 1 (SP1) для Windows 7."
  LangString MonkeyAICheckDllUpdate ${LANGUAGE} "Отсутствует обновление Windows, необходимое для загрузки библиотек DLL. В Windows 7 SP1 x64 установите KB3063858 или равноценное обновление, затем перезагрузите компьютер."
  LangString MonkeyAICheckShellMissing ${LANGUAGE} "Не удалось найти Windows PowerShell. Восстановите этот компонент Windows и повторите попытку."
  LangString MonkeyAICheckShellStart ${LANGUAGE} "Не удалось запустить Windows PowerShell. Проверьте состояние компонента, права на запуск и записи о блокировке запуска."
  LangString MonkeyAICheckShellTimeout ${LANGUAGE} "Проверка PowerShell не вернула результат за 45 секунд. Повторите попытку и посмотрите журнал диагностики."
  LangString MonkeyAICheckShellVersion ${LANGUAGE} "Требуется Windows PowerShell 2.0 или более поздняя версия. В состав Windows 7 SP1 входит подходящая версия. Восстановите компонент Windows PowerShell."
  LangString MonkeyAICheckShellArch ${LANGUAGE} "Запущенный процесс PowerShell не является 64-разрядным. Сохраните журнал диагностики для проверки системного пути и работы установщика."
  LangString MonkeyAICheckShellFailed ${LANGUAGE} "Проверка PowerShell завершилась с кодом $MonkeyAiPowerShellExit. Сохраните журнал диагностики для выяснения причины."
  LangString MonkeyAICheckShellInvalid ${LANGUAGE} "Проверка PowerShell не вернула допустимого результата. Сохраните журнал диагностики для выяснения причины."
  LangString MonkeyAICheckFailed ${LANGUAGE} "Установка не может продолжиться. Не пройдены следующие проверки:"
  LangString MonkeyAICheckLogLabel ${LANGUAGE} "Журнал диагностики:"
!macroend

!macro MonkeyAICheck_ar LANGUAGE
  LangString MonkeyAICheckX64Required ${LANGUAGE} "يلزم إصدار Windows المخصّص لمعمارية x64."
  LangString MonkeyAICheckVersionRequired ${LANGUAGE} "يلزم Windows 7 SP1 أو إصدار أحدث."
  LangString MonkeyAICheckInstallSP1 ${LANGUAGE} "ثبّت حزمة الخدمة الأولى (SP1) لنظام Windows 7 أولًا."
  LangString MonkeyAICheckDllUpdate ${LANGUAGE} "يفتقد Windows تحديثًا يلزم لتحميل ملفات DLL. على نظام Windows 7 SP1 بمعمارية x64، ثبّت التحديث KB3063858 أو تحديثًا مكافئًا، ثم أعد تشغيل الكمبيوتر."
  LangString MonkeyAICheckShellMissing ${LANGUAGE} "تعذّر العثور على Windows PowerShell. أصلح هذا المكوّن من مكوّنات Windows، ثم حاول مرة أخرى."
  LangString MonkeyAICheckShellStart ${LANGUAGE} "تعذّر بدء تشغيل Windows PowerShell. تحقّق من حالة المكوّن وأذونات التشغيل وما إذا كان النظام قد منع تشغيله."
  LangString MonkeyAICheckShellTimeout ${LANGUAGE} "لم يُرجع فحص PowerShell نتيجة خلال 45 ثانية. حاول مرة أخرى وراجع سجل التشخيص."
  LangString MonkeyAICheckShellVersion ${LANGUAGE} "يلزم Windows PowerShell 2.0 أو إصدار أحدث. يتضمّن Windows 7 SP1 إصدارًا متوافقًا. أصلح مكوّن Windows PowerShell."
  LangString MonkeyAICheckShellArch ${LANGUAGE} "عملية PowerShell التي بدأت ليست بإصدار 64 بت. احتفظ بسجل التشخيص لتسهيل مراجعة مسار النظام والفحص الذي يجريه برنامج التثبيت."
  LangString MonkeyAICheckShellFailed ${LANGUAGE} "فشل فحص PowerShell وأعاد رمز الخروج $MonkeyAiPowerShellExit. احتفظ بسجل التشخيص للمساعدة في تحديد السبب."
  LangString MonkeyAICheckShellInvalid ${LANGUAGE} "لم يُرجع فحص PowerShell نتيجة صالحة. احتفظ بسجل التشخيص للمساعدة في تحديد السبب."
  LangString MonkeyAICheckFailed ${LANGUAGE} "تعذّرت متابعة التثبيت لأن الفحوصات التالية لم تنجح:"
  LangString MonkeyAICheckLogLabel ${LANGUAGE} "سجل التشخيص:"
!macroend
