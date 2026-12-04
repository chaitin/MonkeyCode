package directory

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"net"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/go-ldap/ldap/v3"
	"github.com/google/uuid"
)

var ErrDenied = errors.New("目录账号或准入资格无效")
var attribute = regexp.MustCompile(`^[a-zA-Z][a-zA-Z0-9-]*$`)

type Config struct {
	URL    string `json:"url"`
	Base   string `json:"base"`
	BindDN string `json:"bind_dn"`
	CA     string `json:"ca"`
	Login  string `json:"login_attribute"`
	ID     string `json:"id_attribute"`
	Name   string `json:"name_attribute"`
	Email  string `json:"email_attribute"`
	Filter string `json:"filter"`
	Auto   bool   `json:"auto_register"`
}
type Entry struct {
	Subject string `json:"subject"`
	Name    string `json:"name"`
	Email   string `json:"email"`
}

func (c Config) validate() (*url.URL, *tls.Config, error) {
	u, e := url.Parse(c.URL)
	if e != nil || (u.Scheme != "ldaps" && u.Scheme != "ldap") || u.Hostname() == "" || u.User != nil || u.Path != "" || u.RawQuery != "" || u.Fragment != "" {
		return nil, nil, errors.New("请填写 LDAPS 或 StartTLS 服务器地址")
	}
	for _, v := range []string{c.Login, c.ID, c.Name, c.Email} {
		if !attribute.MatchString(v) {
			return nil, nil, errors.New("属性名称无效")
		}
	}
	if c.Base == "" || c.BindDN == "" {
		return nil, nil, errors.New("搜索基准和服务账号不可为空")
	}
	if !strings.EqualFold(c.ID, "entryUUID") && !strings.EqualFold(c.ID, "objectGUID") {
		return nil, nil, errors.New("身份属性必须是 entryUUID 或 objectGUID，不能使用邮箱或登录名")
	}
	if _, e = ldap.ParseDN(c.Base); e != nil {
		return nil, nil, errors.New("搜索基准 DN 无效")
	}
	if _, e = ldap.CompileFilter(c.Filter); e != nil || !strings.HasPrefix(c.Filter, "(") {
		return nil, nil, errors.New("准入过滤条件无效")
	}
	cfg := &tls.Config{ServerName: u.Hostname(), MinVersion: tls.VersionTLS12}
	if c.CA != "" {
		cfg.RootCAs = x509.NewCertPool()
		if !cfg.RootCAs.AppendCertsFromPEM([]byte(c.CA)) {
			return nil, nil, errors.New("企业 CA 无效")
		}
	}
	return u, cfg, nil
}
func (c Config) connect(ctx context.Context) (*ldap.Conn, error) {
	u, cfg, e := c.validate()
	if e != nil {
		return nil, e
	}
	port := u.Port()
	if port == "" {
		port = "636"
		if u.Scheme == "ldap" {
			port = "389"
		}
	}
	wire, e := (&net.Dialer{Timeout: 4 * time.Second}).DialContext(ctx, "tcp", net.JoinHostPort(u.Hostname(), port))
	if e != nil {
		return nil, errors.New("无法连接目录服务器")
	}
	deadline := time.Now().Add(7 * time.Second)
	if d, ok := ctx.Deadline(); ok && d.Before(deadline) {
		deadline = d
	}
	wire.SetDeadline(deadline)
	if u.Scheme == "ldaps" {
		secure := tls.Client(wire, cfg)
		if e = secure.HandshakeContext(ctx); e != nil {
			wire.Close()
			return nil, errors.New("目录 TLS 验证失败")
		}
		wire = secure
	}
	conn := ldap.NewConn(wire, u.Scheme == "ldaps")
	conn.Start()
	conn.SetTimeout(4 * time.Second)
	if u.Scheme == "ldap" {
		if e = conn.StartTLS(cfg); e != nil {
			conn.Close()
			return nil, errors.New("目录 StartTLS 验证失败")
		}
	}
	return conn, nil
}

// AD 的 GUID 前三个字段使用小端字节序。
func swapGUID(b []byte) {
	b[0], b[1], b[2], b[3] = b[3], b[2], b[1], b[0]
	b[4], b[5] = b[5], b[4]
	b[6], b[7] = b[7], b[6]
}
func (c Config) Lookup(ctx context.Context, servicePassword, value string, byID bool, userPassword *string) (Entry, error) {
	if servicePassword == "" || value == "" || userPassword != nil && *userPassword == "" {
		return Entry{}, ErrDenied
	}
	conn, e := c.connect(ctx)
	if e != nil {
		return Entry{}, e
	}
	defer conn.Close()
	if e = conn.Bind(c.BindDN, servicePassword); e != nil {
		return Entry{}, errors.New("目录服务账号绑定失败")
	}
	attr := c.Login
	guid := strings.EqualFold(c.ID, "objectGUID")
	if byID {
		attr = c.ID
		if guid {
			id, e := uuid.Parse(value)
			if e != nil {
				return Entry{}, ErrDenied
			}
			swapGUID(id[:])
			value = string(id[:])
		}
	}
	filter := "(&" + c.Filter + "(" + attr + "=" + ldap.EscapeFilter(value) + "))"
	res, e := conn.Search(ldap.NewSearchRequest(c.Base, ldap.ScopeWholeSubtree, ldap.NeverDerefAliases, 2, 4, false, filter, []string{c.ID, c.Name, c.Email}, nil))
	if e != nil {
		if ldap.IsErrorWithCode(e, ldap.LDAPResultSizeLimitExceeded) {
			return Entry{}, ErrDenied
		}
		return Entry{}, errors.New("目录搜索失败")
	}
	if len(res.Entries) != 1 || len(res.Referrals) > 0 {
		return Entry{}, ErrDenied
	}
	row := res.Entries[0]
	ids := row.GetEqualFoldRawAttributeValues(c.ID)
	if len(ids) != 1 || len(ids[0]) == 0 {
		return Entry{}, ErrDenied
	}
	sub := string(ids[0])
	if guid {
		if len(ids[0]) != 16 {
			return Entry{}, ErrDenied
		}
		id, _ := uuid.FromBytes(ids[0])
		swapGUID(id[:])
		sub = id.String()
	} else if strings.EqualFold(c.ID, "entryUUID") {
		id, e := uuid.Parse(sub)
		if e != nil {
			return Entry{}, ErrDenied
		}
		sub = id.String()
	}
	if row.DN == "" {
		return Entry{}, ErrDenied
	}
	if userPassword != nil {
		user, e := c.connect(ctx)
		if e != nil {
			return Entry{}, e
		}
		defer user.Close()
		if e = user.Bind(row.DN, *userPassword); e != nil {
			return Entry{}, ErrDenied
		}
		// 绑定与搜索之间 DN 可能重新分配，必须再次确认是同一个目录条目。
		check, e := conn.Search(ldap.NewSearchRequest(row.DN, ldap.ScopeBaseObject, ldap.NeverDerefAliases, 1, 4, false, filter, []string{c.ID}, nil))
		if e != nil || len(check.Entries) != 1 || string(check.Entries[0].GetEqualFoldRawAttributeValue(c.ID)) != string(ids[0]) {
			return Entry{}, ErrDenied
		}
	}
	return Entry{sub, row.GetEqualFoldAttributeValue(c.Name), strings.ToLower(strings.TrimSpace(row.GetEqualFoldAttributeValue(c.Email)))}, nil
}
