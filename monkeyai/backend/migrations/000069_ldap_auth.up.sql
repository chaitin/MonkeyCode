CREATE TABLE ldap_connection (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton), id uuid NOT NULL DEFAULT gen_random_uuid(),
 revision bigint NOT NULL DEFAULT 0, enabled boolean NOT NULL DEFAULT false, config jsonb NOT NULL DEFAULT '{}', secret bytea
);
INSERT INTO ldap_connection DEFAULT VALUES;
ALTER TABLE user_identities DROP CONSTRAINT user_identities_provider_check,
 ADD CHECK(provider IN ('github','google','microsoft','gitlab','oidc','baizhiyun','ldap')),
 ADD COLUMN directory_valid_until timestamptz;
CREATE UNIQUE INDEX ldap_member_key ON user_identities(user_id) WHERE provider='ldap' AND deleted_at IS NULL;
ALTER TABLE browser_sessions DROP CONSTRAINT browser_sessions_authentication_method_check,
 ADD CHECK(authentication_method IN ('password','oauth','email_code','ldap'));
CREATE FUNCTION ldap_managed(member_id uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT EXISTS(SELECT 1 FROM user_identities WHERE provider='ldap' AND user_id=member_id AND deleted_at IS NULL)
$$;


-- Serialize session creation with explicit conversion of an existing member.
CREATE FUNCTION guard_ldap_session() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 PERFORM id FROM users WHERE id=NEW.user_id FOR SHARE;
 IF ldap_managed(NEW.user_id) <> (NEW.authentication_method='ldap') OR
    (NEW.authentication_method='ldap' AND NOT EXISTS(SELECT FROM ldap_connection c JOIN user_identities i ON i.issuer=c.id::text WHERE c.enabled AND i.provider='ldap' AND i.user_id=NEW.user_id AND i.deleted_at IS NULL AND i.directory_valid_until>now())) THEN
  RAISE EXCEPTION '账号不支持此认证方式';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER guard_ldap_session BEFORE INSERT ON browser_sessions FOR EACH ROW EXECUTE FUNCTION guard_ldap_session();

CREATE FUNCTION guard_ldap_password() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.password_hash IS NOT NULL AND NEW.password_hash IS DISTINCT FROM OLD.password_hash AND ldap_managed(NEW.id) THEN RAISE EXCEPTION '目录成员不能设置本地密码'; END IF;
 IF OLD.role='admin' AND OLD.status='active' AND OLD.deleted_at IS NULL AND OLD.password_hash IS NOT NULL AND
 (NEW.role<>'admin' OR NEW.status<>'active' OR NEW.deleted_at IS NOT NULL OR NEW.password_hash IS NULL) AND
 EXISTS(SELECT FROM ldap_connection WHERE enabled) THEN
  PERFORM pg_advisory_xact_lock(741211);
  IF NOT EXISTS(SELECT FROM users WHERE id<>NEW.id AND role='admin' AND status='active' AND deleted_at IS NULL AND password_hash IS NOT NULL AND NOT ldap_managed(id)) THEN RAISE EXCEPTION '必须保留本地应急管理员'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER guard_ldap_password BEFORE UPDATE OF password_hash,role,status,deleted_at ON users FOR EACH ROW EXECUTE FUNCTION guard_ldap_password();

CREATE FUNCTION keep_ldap_recovery_login() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE active boolean;
BEGIN
 IF NEW.key='authentication' AND NEW.value->>'password_enabled'='false' THEN
  SELECT enabled INTO active FROM ldap_connection FOR SHARE;
  IF active THEN RAISE EXCEPTION '启用 LDAP 时须保留本地密码登录'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER keep_ldap_recovery_login BEFORE INSERT OR UPDATE ON settings FOR EACH ROW EXECUTE FUNCTION keep_ldap_recovery_login();
