// [INPUT]: 个人媒体模型的 JSON 输入。
// [OUTPUT]: 媒体提供方、型号与配置形状校验；最终能力和权限仍由服务端执行。
// [POS]: sync 个人模型写入边界，不接收积分、授权或上游任意参数。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package sync

func imageProvider(provider string) bool {
	switch provider {
	case "openai_images", "openai_responses_image", "xai", "agnes", "volcengine":
		return true
	}
	return false
}

func videoProviderModel(provider, model string) bool {
	switch provider {
	case "xai":
		return model == "grok-imagine-video-1.5"
	case "minimax":
		return model == "MiniMax-H3"
	case "agnes":
		return model == "agnes-video-2.5" || model == "agnes-video-2.5-flash"
	case "volcengine":
		return model == "doubao-seedance-2-0-260128" || model == "doubao-seedance-2-5-260628"
	}
	return false
}

func uniqueStrings(value any, max int) ([]string, bool) {
	list, ok := value.([]any)
	if !ok || len(list) == 0 || len(list) > max {
		return nil, false
	}
	seen := map[string]bool{}
	result := make([]string, 0, len(list))
	for _, raw := range list {
		text, ok := raw.(string)
		if !ok || text == "" || seen[text] {
			return nil, false
		}
		seen[text] = true
		result = append(result, text)
	}
	return result, true
}

func containsString(list []string, raw any) bool {
	text, ok := raw.(string)
	if !ok {
		return false
	}
	for _, value := range list {
		if value == text {
			return true
		}
	}
	return false
}

func validUserImageConfig(value any) bool {
	config, ok := value.(map[string]any)
	if !ok {
		return false
	}
	qualities, valid := uniqueStrings(config["qualities"], 3)
	if !valid {
		return false
	}
	for _, quality := range qualities {
		if quality != "1K" && quality != "2K" && quality != "4K" {
			return false
		}
	}
	ratios, valid := uniqueStrings(config["aspect_ratios"], 16)
	return valid && containsString(qualities, config["default_quality"]) && containsString(ratios, config["default_aspect_ratio"])
}

func validUserVideoConfig(value any) bool {
	config, ok := value.(map[string]any)
	if !ok {
		return false
	}
	modes, ok := uniqueStrings(config["modes"], 5)
	if !ok {
		return false
	}
	defaults, ok := config["defaults"].(map[string]any)
	if !ok || len(defaults) != len(modes) {
		return false
	}
	for _, mode := range modes {
		switch mode {
		case "text_to_video", "image_to_video", "last_frame_to_video", "first_last_to_video", "reference_image_to_video":
		default:
			return false
		}
		params, ok := defaults[mode].(map[string]any)
		if !ok {
			return false
		}
		if _, ok := trimmedString(params["resolution"]); !ok {
			return false
		}
		if _, ok := trimmedString(params["aspect_ratio"]); !ok {
			return false
		}
		seconds, ok := isSafeInteger(params["duration_seconds"])
		if !ok || seconds < 1 || seconds > 30 {
			return false
		}
		for name, raw := range params {
			switch name {
			case "resolution", "aspect_ratio", "duration_seconds":
			case "generate_audio":
				if _, ok := raw.(bool); !ok {
					return false
				}
			default:
				return false
			}
		}
	}
	if raw, present := config["limits"]; present && raw != nil {
		limits, ok := raw.(map[string]any)
		if !ok {
			return false
		}
		for mode, raw := range limits {
			if !containsString(modes, mode) {
				return false
			}
			if _, ok := raw.(map[string]any); !ok {
				return false
			}
		}
	}
	return true
}
