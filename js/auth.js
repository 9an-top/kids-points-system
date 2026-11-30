// ============================================================
// 账号与登录态
// 服务端模式（http/https）：token + REST API
// 本地模式（file://）    ：localStorage 本地账号，数据按用户名隔离
// ============================================================
const Auth = (() => {
    const TOKEN_KEY = 'kids_points_token';
    const USER_KEY = 'kids_points_user';
    const ACCOUNTS_KEY = 'kids_points_accounts';   // 本地模式账号表
    const ADOPT_FLAG = 'kids_points_legacy_owner'; // 旧数据已归属的账号
    const isServer = location.protocol === 'http:' || location.protocol === 'https:';
    const DATA_KEYS = ['kids', 'transactions', 'pets', 'custom_tasks', 'custom_rewards',
        'custom_task_points', 'custom_reward_points'];
    let redirecting = false;

    // ---------- 登录态存储 ----------
    function getToken() {
        try { return localStorage.getItem(TOKEN_KEY) || ''; } catch (e) { return ''; }
    }
    function getUser() {
        try { return JSON.parse(localStorage.getItem(USER_KEY) || 'null'); } catch (e) { return null; }
    }
    function setSession(token, user) {
        try {
            if (token) localStorage.setItem(TOKEN_KEY, token);
            localStorage.setItem(USER_KEY, JSON.stringify(user || null));
        } catch (e) { /* 隐私模式等场景忽略 */ }
    }
    function clearSession() {
        try {
            localStorage.removeItem(TOKEN_KEY);
            localStorage.removeItem(USER_KEY);
        } catch (e) { }
    }
    function isLoggedIn() {
        return !!(getToken() && getUser());
    }
    function authHeaders(extra) {
        const h = Object.assign({}, extra || {});
        const t = getToken();
        if (t) h['Authorization'] = 'Bearer ' + t;
        return h;
    }

    // ---------- 页面守卫 ----------
    function currentPage() {
        return (location.pathname.split('/').pop() || 'index.html').toLowerCase();
    }
    /** 未登录则跳登录页；返回 false 表示已跳转，调用方应中止后续初始化 */
    function requireLogin() {
        if (!isServer) return true;           // 本地模式无服务端，不做强制
        if (currentPage() === 'login.html') return true;
        if (isLoggedIn()) return true;
        location.replace('login.html');
        return false;
    }
    /** 收到 401：清登录态并跳登录页（避免多次跳转） */
    function handleUnauthorized(msg) {
        clearSession();
        if (redirecting) return;
        if (currentPage() === 'login.html') return;
        redirecting = true;
        try { sessionStorage.setItem('kids_login_notice', msg || '登录已过期，请重新登录'); } catch (e) { }
        location.replace('login.html');
    }

    // ---------- 校验 ----------
    function validatePassword(password) {
        if (!password) return '请填写密码';
        if (password.length < 6 || password.length > 64) return '密码需 6-64 个字符';
        return null;
    }
    function validateAccount(username, password) {
        if (!username || !password) return '请填写用户名和密码';
        if (username.length < 3 || username.length > 24) return '用户名需 3-24 个字符';
        if (!/^[A-Za-z0-9_\u4e00-\u9fa5]+$/.test(username)) return '用户名只能包含字母、数字、下划线或中文';
        return validatePassword(password);
    }
    // 把服务端的英文错误码翻译成中文提示
    function translateError(msg) {
        const map = {
            'invalid credentials': '用户名或密码错误',
            'username taken': '该用户名已被注册',
            'unauthorized': '登录已过期，请重新登录',
            'invalid password': '密码错误',
            'old password incorrect': '原密码错误',
            'username and password required': '请填写用户名和密码',
            'username length must be 3-24': '用户名需 3-24 个字符',
            'password length must be 6-64': '密码需 6-64 个字符',
            'username may only contain letters, digits or underscore': '用户名只能包含字母、数字或下划线',
        };
        return map[msg] || msg;
    }

    // ---------- 本地模式：账号表 ----------
    function _accounts() {
        try { return JSON.parse(localStorage.getItem(ACCOUNTS_KEY) || '[]'); } catch (e) { return []; }
    }
    function _saveAccounts(list) {
        try { localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(list)); } catch (e) { }
    }
    // 本地模式仅用于单机预览，使用简单散列（非加密强度）
    function _hashSync(text) {
        let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
        for (let i = 0; i < text.length; i++) {
            const ch = text.charCodeAt(i);
            h1 = Math.imul(h1 ^ ch, 2654435761);
            h2 = Math.imul(h2 ^ ch, 1597334677);
        }
        h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
        h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
        return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
    }
    function _hashPwd(username, password) {
        return _hashSync(username.toLowerCase() + '::' + password);
    }
    // 首次登录的账号继承旧版本（无账号时代）的本地数据
    function _adoptLegacyData(username) {
        let owner = null;
        try { owner = localStorage.getItem(ADOPT_FLAG); } catch (e) { }
        if (owner) return false;
        const prefix = 'kids_points_' + encodeURIComponent(username) + '_';
        DATA_KEYS.forEach(k => {
            const legacy = localStorage.getItem('kids_points_' + k);
            if (legacy !== null && localStorage.getItem(prefix + k) === null) {
                try { localStorage.setItem(prefix + k, legacy); } catch (e) { }
            }
        });
        try { localStorage.setItem(ADOPT_FLAG, username); } catch (e) { }
        return true;
    }
    function localRegister(username, password) {
        const err = validateAccount(username, password);
        if (err) throw new Error(err);
        const list = _accounts();
        if (list.some(a => a.username.toLowerCase() === username.toLowerCase())) {
            throw new Error('该用户名已被注册');
        }
        list.push({ username, hash: _hashPwd(username, password), createdAt: new Date().toISOString().slice(0, 10) });
        _saveAccounts(list);
        setSession('local', { id: 'local_' + username, username });
        _adoptLegacyData(username);
        return { id: 'local_' + username, username };
    }
    function localLogin(username, password) {
        const acc = _accounts().find(a => a.username.toLowerCase() === username.toLowerCase());
        if (!acc || acc.hash !== _hashPwd(acc.username, password)) {
            throw new Error('用户名或密码错误');
        }
        setSession('local', { id: 'local_' + acc.username, username: acc.username });
        _adoptLegacyData(acc.username);
        return { id: 'local_' + acc.username, username: acc.username };
    }
    function hasAccounts() {
        return _accounts().length > 0;
    }
    function localVerify(password) {
        const u = getUser();
        if (!u) return false;
        const acc = _accounts().find(a => a.username.toLowerCase() === u.username.toLowerCase());
        return !!acc && acc.hash === _hashPwd(acc.username, password);
    }
    function localChangePassword(oldPwd, newPwd) {
        const u = getUser();
        if (!u) throw new Error('未登录');
        const list = _accounts();
        const acc = list.find(a => a.username.toLowerCase() === u.username.toLowerCase());
        if (!acc) throw new Error('账号不存在');
        if (acc.hash !== _hashPwd(acc.username, oldPwd)) throw new Error('原密码错误');
        const err = validateAccount(acc.username, newPwd);
        if (err) throw new Error(err);
        acc.hash = _hashPwd(acc.username, newPwd);
        _saveAccounts(list);
        return true;
    }

    // ---------- 服务端调用 ----------
    async function _post(path, body) {
        const resp = await fetch('/api/' + path, {
            method: 'POST',
            headers: authHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify(body || {})
        });
        let data = {};
        try { data = await resp.json(); } catch (e) { }
        if (!resp.ok) throw new Error(translateError(data.error || ('请求失败 ' + resp.status)));
        return data;
    }

    async function register(username, password) {
        if (!isServer) return localRegister(username, password);
        const err = validateAccount(username, password);
        if (err) throw new Error(err);
        const data = await _post('auth/register', { username, password });
        setSession(data.token, data.user);
        return data.user;
    }
    async function login(username, password) {
        if (!isServer) return localLogin(username, password);
        if (!username || !password) throw new Error('请填写用户名和密码');
        const data = await _post('auth/login', { username, password });
        setSession(data.token, data.user);
        return data.user;
    }
    async function logout() {
        if (isServer && getToken()) {
            try { await _post('auth/logout', {}); } catch (e) { /* 网络异常也照常清理本地登录态 */ }
        }
        clearSession();
        location.replace('login.html');
    }
    /** 敏感操作前的密码确认 */
    async function verifyPassword(password) {
        if (!isServer) return localVerify(password);
        try {
            await _post('auth/verify', { password });
            return true;
        } catch (e) {
            return false;
        }
    }
    async function changePassword(oldPwd, newPwd) {
        if (!isServer) return localChangePassword(oldPwd, newPwd);
        const err = validatePassword(newPwd);
        if (err) throw new Error(err);
        await _post('auth/password', { oldPassword: oldPwd, newPassword: newPwd });
        return true;
    }

    return {
        isServer, isLoggedIn, getUser, getToken, setSession, clearSession, authHeaders,
        requireLogin, handleUnauthorized, validate: validateAccount, translateError, hasAccounts,
        register, login, logout, verifyPassword, changePassword,
        localVerify
    };
})();
