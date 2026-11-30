-- Do not silently turn directory-managed members back into local accounts.
DO $$ BEGIN IF EXISTS(SELECT FROM user_identities WHERE provider='ldap') THEN RAISE EXCEPTION '存在目录身份，须先完成账号迁移'; END IF; END $$;
DROP TRIGGER guard_ldap_session ON browser_sessions;
DROP FUNCTION guard_ldap_session();
DROP TRIGGER guard_ldap_password ON users;
DROP FUNCTION guard_ldap_password();
DROP FUNCTION ldap_managed(uuid);
DROP TRIGGER keep_ldap_recovery_login ON settings;
DROP FUNCTION keep_ldap_recovery_login();
DELETE FROM browser_sessions WHERE authentication_method='ldap';
ALTER TABLE browser_sessions DROP CONSTRAINT browser_sessions_authentication_method_check, ADD CHECK(authentication_method IN ('password','oauth','email_code'));
DROP INDEX ldap_member_key;
ALTER TABLE user_identities DROP COLUMN directory_valid_until, DROP CONSTRAINT user_identities_provider_check, ADD CHECK(provider IN ('github','google','microsoft','gitlab','oidc','baizhiyun'));
DROP TABLE ldap_connection;
