# CitizenID and custom OIDC login

Use [local accounts](deployment.md#add-members) for the published server kit. `kit-v0.3.1` and the top-level server configuration on `master` both set `oidc_providers: []` in `synapse/homeserver.yaml.template`. Neither passes CitizenID credentials to Synapse. Setting `CITIZENID_CLIENT_ID` and `CITIZENID_CLIENT_SECRET` in `.env` alone will not enable sign-in or verified badges.

## Planning a custom integration

Treat OIDC as a change to account provisioning and the public proxy. Keep a working local administrator, take a [backup](backup.md) and test with disposable accounts on an isolated installation first.

1. Check the [CitizenID integrator guide](https://docs.citizenid.space/integrator-guide/) for current enrollment, supported scopes and claims. Register a web client. For a Synapse `public_baseurl` of `https://radio.example.org/`, the callback is `https://radio.example.org/_synapse/client/oidc/callback`. Use the **service hostname**, even if Matrix IDs use a different identity domain.
2. Review the Synapse OIDC requirements for the exact image you're running. Configure the issuer, client ID, protected secret source and user mapping in your own deployment. The entrypoint regenerates `/data/homeserver.yaml` on startup. Make durable changes to the template and service configuration, not that rendered file. Keep credentials out of source control and logs.
3. Request `openid` and only the extra claims your mapping needs. Check support for `profile`, `email`, `roles` or `rsi.profile` with the provider. Verify the actual claim names, types and values before setting `attribute_requirements`. A login is not proof of a verified game identity. Don't link an existing local account on a display name alone.
4. Route only the SSO client paths and callback required by your Synapse version. The [sample Caddyfile](deployment.md#supply-the-missing-caddyfile) denies unmatched routes. Do not forward all of `/_synapse/` or expose `/_synapse/admin`.

## Verify and troubleshoot

- Check `/_matrix/client/v3/login` for the intended SSO provider. If it is absent, check whether Synapse loaded the provider configuration and can reach the issuer's OIDC discovery endpoint over trusted HTTPS.
- The desktop client shows **Sign in with CitizenID** for any `m.login.sso` flow. It looks for a provider ID matching `citizenid` case-insensitively, otherwise it selects the first listed provider. Check the actual provider and browser destination before signing in. This build does not publish a verified RSI claim from that login.
- For `invalid redirect_uri`, compare scheme, hostname, path and trailing slash with the exact registered callback. A 404 may mean the proxy never passed the callback to Synapse.
- Test a permitted identity, an ineligible identity and repeat sign-in. Confirm repeat sign-in returns to the same account. Check that local administrator access still works before relying on SSO.
- Before disabling a custom provider, arrange another sign-in method for affected members. Revert the provider and proxy configuration together. Removing SSO does not give those accounts passwords.
