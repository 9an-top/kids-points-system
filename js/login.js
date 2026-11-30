// ============================================================
// 登录 / 注册页逻辑
// ============================================================
(function () {
    const form = document.getElementById('authForm');
    const tabs = document.querySelectorAll('.auth-tab');
    const confirmGroup = document.getElementById('confirmGroup');
    const password2 = document.getElementById('password2');
    const errorBox = document.getElementById('authError');
    const submitBtn = document.getElementById('authSubmit');
    const switchLink = document.getElementById('switchLink');
    const authTip = document.getElementById('authTip');
    const footer = document.getElementById('authFooter');
    const usernameEl = document.getElementById('username');
    const passwordEl = document.getElementById('password');

    let mode = 'login';
    let busy = false;

    // 已登录直接进首页
    if (Auth.isLoggedIn()) {
        location.replace('index.html');
        return;
    }

    // 本地模式：首次使用引导注册
    if (!Auth.isServer) {
        footer.textContent = '本地模式（直接打开网页文件）：账号仅保存在本机浏览器';
        if (!Auth.hasAccounts()) {
            setMode('register');
        }
    }

    // 从其他页面跳转过来的提示（如登录过期）——先缓存，等 setMode 重置后再显示
    let noticeMsg = '';
    try {
        noticeMsg = sessionStorage.getItem('kids_login_notice') || '';
        if (noticeMsg) sessionStorage.removeItem('kids_login_notice');
    } catch (e) { }

    function showError(msg) {
        errorBox.textContent = msg || '';
    }

    function setMode(next, focus = true) {
        mode = next;
        const isRegister = next === 'register';
        tabs.forEach(t => t.classList.toggle('active', t.dataset.mode === next));
        confirmGroup.hidden = !isRegister;
        password2.required = isRegister;
        submitBtn.textContent = isRegister ? '注 册' : '登 录';
        passwordEl.autocomplete = isRegister ? 'new-password' : 'current-password';
        passwordEl.placeholder = isRegister ? '6-64 位，请牢记' : '请输入密码';
        authTip.innerHTML = isRegister
            ? '已有账号？<a href="javascript:void(0)" id="switchLink">返回登录</a>'
            : '还没有账号？<a href="javascript:void(0)" id="switchLink">立即注册</a>';
        bindSwitch();
        showError('');
        if (focus) usernameEl.focus();   // 初始渲染不抢焦点，避免手机自动弹键盘
    }

    function bindSwitch() {
        const link = document.getElementById('switchLink');
        if (!link) return;
        link.onclick = () => setMode(mode === 'register' ? 'login' : 'register');
    }
    bindSwitch();
    tabs.forEach(t => { t.onclick = () => setMode(t.dataset.mode); });
    if (mode === 'login') setMode('login', false);   // 统一初始占位文案与按钮状态
    if (noticeMsg) showError(noticeMsg);

    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (busy) return;
        showError('');

        const username = usernameEl.value.trim();
        const password = passwordEl.value;

        const err = Auth.validate(username, password);
        if (err) { showError(err); return; }
        if (mode === 'register' && password !== password2.value) {
            showError('两次输入的密码不一致');
            return;
        }

        busy = true;
        submitBtn.disabled = true;
        submitBtn.textContent = mode === 'register' ? '注册中…' : '登录中…';
        try {
            if (mode === 'register') {
                await Auth.register(username, password);
            } else {
                await Auth.login(username, password);
            }
            location.replace('index.html');
        } catch (err2) {
            showError((err2 && err2.message) || '操作失败，请重试');
            submitBtn.disabled = false;
            submitBtn.textContent = mode === 'register' ? '注 册' : '登 录';
            busy = false;
        }
    });
})();
