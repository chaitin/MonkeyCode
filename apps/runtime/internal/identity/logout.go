// [INPUT]: 依赖凭据封装、实际 OAuth client、跨进程锁和网关撤销。
// [OUTPUT]: 提供已保存凭据的撤销和条件删除，保留并发登录的新凭据。
// [POS]: identity 的离线退出路径；网络等待在凭据事务之外。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package identity

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// RevokeStoredCredentials 由宿主或 logout 子命令调用：access token 快到期就先续一次，用它删这台设备的网关密钥，
// 再撤销两个 token，最后删文件。撤销失败也删文件——服务端那边到期自会失效，本机不能留着凭据。
// 撤销走网络、可能要好几秒，凭据锁不拿着它：最后在锁里核对文件还是开头读到的那份再删，这期间一次新登录写进来的凭据留着。
func RevokeStoredCredentials(ctx context.Context, profileDir string, dataKey []byte, log func(string)) {
	file := filepath.Join(profileDir, CredentialsFile)
	stored, err := readCredentialsLocked(profileDir, file, dataKey, log)
	if errors.Is(err, errCredentialsLock) {
		return
	}
	if errors.Is(err, errCredentialClient) {
		log("stored credentials belong to an unsupported OAuth client; keeping them")
		return
	}
	defer deleteUnlessReplaced(profileDir, dataKey, stored, log)
	if err != nil {
		log("stored credentials unreadable; deleting them without revocation")
		return
	}
	if stored == nil {
		return
	}
	if stored.Tokens == nil {
		if stored.GatewayKey != nil {
			log("no tokens left to revoke the gateway key with; it expires on its own")
		}
		return
	}
	endpoints := DiscoverEndpoints(ctx, stored.Server)
	endpoints.ClientID = oauthClient(stored.ClientID)
	tokens := stored.Tokens
	var replaced *TokenSet
	if time.Until(parseTime(tokens.ExpiresAt)).Milliseconds() <= refreshBeforeMs {
		if renewed, err := RefreshTokens(ctx, endpoints, tokens.RefreshToken); err == nil {
			replaced, tokens = stored.Tokens, renewed
		} else {
			log("access token refresh before logout failed; trying with the stored token")
		}
	}
	if stored.GatewayKey != nil {
		request, err := http.NewRequestWithContext(ctx, http.MethodDelete, strings.TrimRight(stored.Server, "/")+"/api/v1/api-keys/"+url.PathEscape(stored.GatewayKey.ID), nil)
		if err == nil {
			request.Header.Set("Authorization", "Bearer "+tokens.AccessToken)
			if response, err := httpClient.Do(request); err != nil {
				log("gateway key revocation failed; it expires on its own")
			} else {
				response.Body.Close()
				if (response.StatusCode < 200 || response.StatusCode >= 300) && response.StatusCode != http.StatusNotFound {
					log(fmt.Sprintf("gateway key revocation returned %d; it expires on its own", response.StatusCode))
				}
			}
		}
	}
	revokeTokens(ctx, endpoints, tokens)
	if replaced != nil {
		revokeTokens(ctx, endpoints, replaced)
	}
}

// deleteUnlessReplaced 在凭据锁里删凭据文件，除非它已经换成了另一套 token（开头读的时候没有 token 或读不出来，现在却有了）。
func deleteUnlessReplaced(profileDir string, dataKey []byte, read *Credentials, log func(string)) {
	file := filepath.Join(profileDir, CredentialsFile)
	release, lockErr := lockCredentials(profileDir, log)
	if lockErr != nil {
		return
	}
	defer release()
	now, err := ReadCredentials(file, dataKey)
	if errors.Is(err, errCredentialClient) || now != nil && read != nil && oauthClient(now.ClientID) != oauthClient(read.ClientID) {
		log("credential OAuth client changed during logout; keeping the file")
		return
	}
	if err == nil && now != nil && now.Tokens != nil && (read == nil || read.Tokens == nil || now.Tokens.RefreshToken != read.Tokens.RefreshToken) {
		log("credentials were replaced by a new login during logout; keeping them")
		return
	}
	_ = os.Remove(file)
}
