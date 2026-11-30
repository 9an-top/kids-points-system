// ============================================================
// 积分乐园 v2.0 — 主应用逻辑
// 蓝色主题 · Toast 通知 · 自定义确认弹窗
// ============================================================

// ===== Toast 通知系统 =====
function showToast(msg, type = 'success', duration = 2400) {
    const container = document.getElementById('toastContainer');
    if (!container) return;

    const icons = { success: '✅', error: '❌', info: 'ℹ️', warn: '⚠️' };
    const el = document.createElement('div');
    el.className = `toast toast-${type}`;
    el.innerHTML = `<span class="toast-icon">${icons[type] || '💬'}</span><span class="toast-msg">${msg}</span>`;
    container.appendChild(el);

    setTimeout(() => {
        el.classList.add('toast-out');
        setTimeout(() => el.remove(), 300);
    }, duration);
}

// ===== 自定义确认弹窗（替换 confirm()）=====
function showConfirm({ icon = '❓', title = '确认操作', message = '', confirmText = '确认', cancelText = '取消', danger = false } = {}) {
    return new Promise(resolve => {
        const overlay = document.getElementById('confirmOverlay');
        if (!overlay) { resolve(false); return; }

        const btnStyle = danger
            ? 'background: linear-gradient(135deg,#EF4444,#B91C1C) !important; color:white; box-shadow:0 4px 14px rgba(239,68,68,0.35);'
            : 'background: linear-gradient(135deg,#60A5FA,#2563EB); color:white; box-shadow:0 4px 14px rgba(37,99,235,0.35);';

        overlay.innerHTML = `
            <div class="confirm-box">
                <div class="confirm-icon">${icon}</div>
                <h4>${title}</h4>
                ${message ? `<p>${message}</p>` : ''}
                <div class="confirm-actions">
                    <button class="btn btn-cancel" id="confirmCancelBtn">${cancelText}</button>
                    <button class="btn" id="confirmOkBtn" style="${btnStyle} min-height:48px;border-radius:14px;font-weight:600;">${confirmText}</button>
                </div>
            </div>`;
        overlay.classList.add('active');

        const cleanup = (result) => {
            overlay.classList.remove('active');
            overlay.innerHTML = '';
            resolve(result);
        };

        document.getElementById('confirmOkBtn').onclick = () => cleanup(true);
        document.getElementById('confirmCancelBtn').onclick = () => cleanup(false);
        overlay.onclick = (e) => { if (e.target === overlay) cleanup(false); };
    });
}

// ===== 页面路由 =====
function bootPage() {
    // 未登录直接跳登录页，避免带着 null 数据渲染
    if (typeof Auth !== 'undefined' && !Auth.requireLogin()) return;
    initPage().catch(err => {
        // 登录过期属于正常跳转流程，不当作错误刷屏
        const msg = (err && err.message) || '';
        if (msg.indexOf('登录过期') >= 0 || msg.indexOf('登录已过期') >= 0) return;
        console.error('页面初始化失败:', err);
    });
}
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootPage);
} else {
    bootPage();
}

async function initPage() {
    const path = window.location.pathname;
    // 预设任务/奖励的积分覆盖值：登录后统一预加载（各页面渲染时直接命中缓存）
    await preloadCustomPoints().catch(() => { });
    // 统一 await，异常交由 bootPage 统一捕获（含登录过期跳转）
    if (path.includes('earn.html'))         await initEarnPage();
    else if (path.includes('redeem.html'))  await initRedeemPage();
    else if (path.includes('history.html')) await initHistoryPage();
    else if (path.includes('pet.html'))     await initPetPage();
    else if (path.includes('mine.html'))    await initMinePage();
    else                                    await initHomePage();
}

// ============================================================
// 头像工具（兼容 emoji、预设卡通头像与本地图片 data:image base64）
// ============================================================
// 预设卡通头像（风格参考 teacher-station：卡通人物 + 小动物，SVG 圆形底）
const AVATAR_PRESETS = [
    { file: 'kid_boy',     name: '小男孩' }, { file: 'kid_girl',    name: '小女孩' },
    { file: 'kid_glasses', name: '眼镜娃' }, { file: 'kid_baby',    name: '小婴儿' },
    { file: 'kid_curl',    name: '卷发娃' }, { file: 'kid_blond',   name: '金发娃' },
    { file: 'an_cat',      name: '小猫'   }, { file: 'an_rabbit',   name: '兔兔'   },
    { file: 'an_panda',    name: '熊猫'   }, { file: 'an_bear',     name: '小熊'   },
    { file: 'an_chick',    name: '小鸡'   }, { file: 'an_fox',      name: '小狐'   },
    { file: 'an_hamster',  name: '仓鼠'   }, { file: 'an_frog',     name: '青蛙'   },
];
const AVATAR_DEFAULT = 'img/avatars/kid_boy.svg';
const isPresetAvatar = a => typeof a === 'string' && a.startsWith('img/avatars/');

function isImageAvatar(avatar) {
    return typeof avatar === 'string' && (avatar.startsWith('data:image') || isPresetAvatar(avatar));
}

/** 头像 HTML：图片/预设头像渲染 <img>，emoji 渲染文本；无头像回退默认预设 */
function kidAvatarHtml(kid, cssClass) {
    if (!kid.avatar) return `<img class="${cssClass} avatar-img" src="${AVATAR_DEFAULT}" alt="${esc(kid.name || '')}">`;
    if (isImageAvatar(kid.avatar)) {
        return `<img class="${cssClass} avatar-img" src="${kid.avatar}" alt="${esc(kid.name || '')}">`;
    }
    return `<span class="${cssClass}">${esc(kid.avatar)}</span>`;
}

// ============================================================
// 本地图片头像：居中裁方 → 256×256 → JPEG base64（约 20~60KB）
// ============================================================
function compressAvatarFile(file) {
    return new Promise((resolve, reject) => {
        if (!file.type || !file.type.startsWith('image/')) return reject(new Error('not an image'));
        if (file.size > 10 * 1024 * 1024) return reject(new Error('file too large'));
        const url = URL.createObjectURL(file);
        const img = new Image();
        img.onload = () => {
            const size = 256;
            const side = Math.min(img.width, img.height);
            const canvas = document.createElement('canvas');
            canvas.width = size; canvas.height = size;
            canvas.getContext('2d').drawImage(
                img, (img.width - side) / 2, (img.height - side) / 2, side, side,
                0, 0, size, size);
            URL.revokeObjectURL(url);
            try { resolve(canvas.toDataURL('image/jpeg', 0.85)); }
            catch (e) { reject(e); }
        };
        img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('decode failed')); };
        img.src = url;
    });
}

/**
 * 绑定头像选择器（emoji 选项 + 📷上传照片 选项）
 * @param selectorId  .avatar-selector 容器 ID
 * @param fileInputId 对应隐藏 file input 的 ID
 * @param getAvatar   读取当前选中值（emoji 或 data:image URL）
 * @param setAvatar   写入选中值
 */
function wireAvatarPicker(selectorId, fileInputId, getAvatar, setAvatar) {
    const selector = document.getElementById(selectorId);
    const fileInput = document.getElementById(fileInputId);
    if (!selector || !fileInput) return;
    // 首次绑定：用 JS 生成 预设卡通头像 + emoji 选项（置于上传格之前），避免多处 HTML 手工维护
    if (!selector.dataset.built) {
        const uploadCell = selector.querySelector('[data-avatar="upload"]');
        const emojis = ['👦', '👧', '🧒', '👶', '😄', '🥰'];
        const html = AVATAR_PRESETS.map(p =>
            `<span class="avatar-option avatar-preset" data-avatar="img/avatars/${p.file}.svg" title="${p.name}"><img src="img/avatars/${p.file}.svg" alt="${p.name}"></span>`
        ).concat(emojis.map(e =>
            `<span class="avatar-option" data-avatar="${e}">${e}</span>`
        )).join('');
        if (uploadCell) uploadCell.insertAdjacentHTML('beforebegin', html);
        else selector.insertAdjacentHTML('beforeend', html);
        selector.dataset.built = '1';
    }
    const options = selector.querySelectorAll('.avatar-option');
    const uploadOption = selector.querySelector('[data-avatar="upload"]');

    function refresh() {
        const cur = getAvatar();
        options.forEach(o => {
            // 上传格只在"本地照片(data:image)"时高亮；预设卡通头像走各自的 data-avatar 匹配
            const match = o.dataset.avatar === 'upload'
                ? (typeof cur === 'string' && cur.startsWith('data:image'))
                : o.dataset.avatar === cur;
            o.classList.toggle('selected', match);
        });
    }
    options.forEach(option => {
        option.onclick = () => {
            if (option.dataset.avatar === 'upload') { fileInput.click(); return; }
            setAvatar(option.dataset.avatar);
            if (uploadOption) uploadOption.innerHTML = '📷'; // 切回 emoji 时还原上传格
            refresh();
        };
    });
    fileInput.onchange = () => {
        const file = fileInput.files && fileInput.files[0];
        fileInput.value = '';
        if (!file) return;
        compressAvatarFile(file).then(dataUrl => {
            setAvatar(dataUrl);
            if (uploadOption) uploadOption.innerHTML = `<img class="avatar-upload-preview" src="${dataUrl}" alt="头像">`;
            refresh();
            showToast('头像已上传，点「添加/保存」生效', 'success');
        }).catch(() => showToast('无法读取该图片，请换一张试试！', 'error'));
    };
    refresh();
}

// ============================================================
// 首页
// ============================================================
async function initHomePage() {
    const kids = await dataManager.getKids();
    renderKidsList(kids);
    const transactions = await dataManager.getTransactions();
    renderRecentActivity(transactions.slice(-10).reverse());
}

function renderKidsList(kids) {
    const container = document.getElementById('kidsList');
    if (!container) return;

    if (kids.length === 0) {
        container.innerHTML = `
            <div class="empty-state" style="grid-column:1/-1;">
                <div class="icon">👶</div>
                <p>还没有添加宝贝，去「我的」添加吧！</p>
            </div>`;
        return;
    }

    container.innerHTML = kids.map(kid => `
        <div class="kid-card">
            ${kidAvatarHtml(kid, 'avatar')}
            <div class="name">${esc(kid.name)}</div>
            <div class="points-badge">
                <span>${kid.totalPoints}</span>
                <span style="font-size:0.8rem;font-weight:500;opacity:0.75;">分</span>
            </div>
        </div>
    `).join('');
}

function renderRecentActivity(transactions) {
    const container = document.getElementById('recentList');
    if (!container) return;

    if (transactions.length === 0) {
        container.innerHTML = '<div class="empty-state"><div class="icon">📝</div><p>暂无活动记录</p></div>';
        return;
    }

    // 入参已由调用方取最近10条并按最新在前排序
    container.innerHTML = transactions.map(tx => {
        const isEarn = tx.type === 'earn';
        const pts = tx.points > 0 ? `+${tx.points}` : tx.points;
        return `
        <div class="activity-item">
            <div class="icon ${tx.type}">${isEarn ? '✨' : '🎁'}</div>
            <div class="details">
                <div class="reason">${esc(tx.reason)}</div>
                <div class="meta">${esc(tx.date)}</div>
            </div>
            <div class="points ${tx.type}">${pts}</div>
        </div>`;
    }).join('');
}

// ============================================================
// 赚积分页
// ============================================================
async function initEarnPage() {
    const kids = await dataManager.getKids();
    populateKidSelect('quickKidSelect', kids, false, true);

    const sel = document.getElementById('quickKidSelect');
    if (sel) sel.addEventListener('change', updateEarnPointsDisplay);
    updateEarnPointsDisplay();

    const defaultTasks = dataManager.getDefaultTasks();
    renderQuickTasks(defaultTasks, 'quickTasks', false);

    const customTasks = await dataManager.getCustomTasks();
    renderQuickTasks(customTasks, 'customTasks', true);

    document.getElementById('addTaskForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        await addCustomTask();
    });
}

async function renderQuickTasks(tasks, containerId, isCustom) {
    const container = document.getElementById(containerId);
    if (!container) return;

    const custom = await getCustomTaskPoints();
    const isEdit = !isCustom && editPresetTasks;

    let html = tasks.map((task, idx) => {
        // 自定义任务使用自身 points，不再去查预设积分覆盖表，避免名称冲突串值
        const pts = isCustom ? task.points : (custom[task.reason] || task.points);
        // 本地模式下自定义任务可能没有 id，回退用数组下标（与 dataManager.deleteCustomTask 的本地实现一致）
        const taskKey = task.id != null && task.id !== '' ? task.id : idx;
        if (isEdit) {
            return `
                <div class="task-btn" style="cursor:default;">
                    <span class="task-icon">${task.icon || '✨'}</span>
                    <span class="task-reason">${esc(task.reason)}</span>
                    <input class="task-pts-input" type="number" min="1" value="${pts}"
                           data-reason="${esc(task.reason)}">
                </div>`;
        }
        if (isCustom) {
            return `
                <div class="task-btn custom-task" data-reason="${esc(task.reason)}" data-points="${pts}" data-task-id="${esc(taskKey)}" style="position:relative;cursor:pointer;">
                    <span class="task-icon">${task.icon || '✨'}</span>
                    <span class="task-reason">${esc(task.reason)}</span>
                    <span class="task-points">+${pts}</span>
                    <span class="task-del-btn" data-del-task-id="${esc(taskKey)}" title="删除">✕</span>
                </div>`;
        }
        return `
            <button class="task-btn" data-reason="${esc(task.reason)}" data-points="${pts}">
                <span class="task-icon">${task.icon || '✨'}</span>
                <span class="task-reason">${esc(task.reason)}</span>
                <span class="task-points">+${pts}</span>
            </button>`;
    }).join('');

    if (isCustom && !isEdit) {
        html += `
            <button class="task-btn add-task-btn" onclick="openAddTaskModal()">
                <span class="plus-icon">➕</span>
                <span>添加任务</span>
            </button>`;
    }

    container.innerHTML = html;

    // 事件委托：通过 data-reason/data-task-id 处理加分与删除，避免 reason 注入 JS
    if (!isEdit) {
        container.onclick = async (e) => {
            const del = e.target.closest('.task-del-btn');
            if (del && del.dataset.delTaskId != null) {
                e.stopPropagation();
                await deleteCustomTask(del.dataset.delTaskId);
                return;
            }
            const btn = e.target.closest('.task-btn[data-reason]');
            if (btn && btn.dataset.reason) {
                await quickAddPoints(btn.dataset.reason, parseInt(btn.dataset.points || '0', 10));
            }
        };
    } else {
        container.onclick = null;
    }
}

// ===== 预设任务/奖励积分缓存 =====
let _cachedTaskPoints = null;
let _cachedRewardPoints = null;

async function getCustomTaskPoints() {
    if (_cachedTaskPoints === null) _cachedTaskPoints = await dataManager.getCustomTaskPoints();
    return _cachedTaskPoints;
}
async function getCustomRewardPoints() {
    if (_cachedRewardPoints === null) _cachedRewardPoints = await dataManager.getCustomRewardPoints();
    return _cachedRewardPoints;
}
async function saveCustomTaskPoints(data) {
    _cachedTaskPoints = data;
    await dataManager.saveCustomTaskPoints(data);
}
async function saveCustomRewardPoints(data) {
    _cachedRewardPoints = data;
    await dataManager.saveCustomRewardPoints(data);
}
async function preloadCustomPoints() {
    _cachedTaskPoints = await dataManager.getCustomTaskPoints();
    _cachedRewardPoints = await dataManager.getCustomRewardPoints();
}
// 注意：不要在这里直接调用——未登录时发请求会产生无意义的 401，
// 改由 initPage（已通过登录守卫）统一预加载。

// 编辑状态
let editPresetTasks = false;
let editPresetRewards = false;

async function toggleEditPresetTasks() {
    editPresetTasks = !editPresetTasks;
    const btn = document.getElementById('editPresetTasksBtn');
    if (editPresetTasks) {
        btn.textContent = '💾 保存';
        btn.classList.add('saving');
    } else {
        btn.textContent = '✏️ 编辑';
        btn.classList.remove('saving');
        const inputs = document.querySelectorAll('#quickTasks .task-pts-input');
        const custom = {};
        inputs.forEach(inp => {
            const reason = inp.dataset.reason;
            const val = parseInt(inp.value);
            if (reason && val > 0) custom[reason] = val;
        });
        await saveCustomTaskPoints(custom);
        showToast('预设任务积分已保存！', 'success');
    }
    const tasks = dataManager.getDefaultTasks();
    renderQuickTasks(tasks, 'quickTasks', false);
}

async function toggleEditPresetRewards() {
    editPresetRewards = !editPresetRewards;
    const btn = document.getElementById('editPresetRewardsBtn');
    if (editPresetRewards) {
        btn.textContent = '💾 保存';
        btn.classList.add('saving');
    } else {
        btn.textContent = '✏️ 编辑';
        btn.classList.remove('saving');
        const inputs = document.querySelectorAll('#presetRewards .task-pts-input');
        const custom = {};
        inputs.forEach(inp => {
            const name = inp.dataset.reason;
            const val = parseInt(inp.value);
            if (name && val > 0) custom[name] = val;
        });
        await saveCustomRewardPoints(custom);
        showToast('预设奖励积分已保存！', 'success');
    }
    // 编辑态切换后统一重渲染（修复原代码重复渲染两次的问题）
    const r = await dataManager.getRewards();
    renderRewardButtons(r, 'presetRewards', false);
}

// 快速加分
async function quickAddPoints(reason, points) {
    const kidId = document.getElementById('quickKidSelect')?.value;
    if (!kidId) { showToast('请先选择宝贝！', 'warn'); return; }

    // 分值由渲染层传入（已含预设覆盖），这里不再二次查覆盖，避免自定义任务同名词条串值
    const pts = Math.max(parseInt(points, 10) || 0, 0);

    const kids = await dataManager.getKids();
    const kid = kids.find(k => k.id === kidId);
    const kidName = kid ? kid.name : '宝贝';

    const ok = await showConfirm({
        icon: '✨',
        title: `确认加分`,
        message: `给 <strong>${esc(kidName)}</strong> 的「${esc(reason)}」<br>加 <strong style="color:var(--earn-dark)">${pts}</strong> 积分？`,
        confirmText: `确认 +${pts}`,
    });
    if (!ok) return;

    try {
        await dataManager.addTransaction({ kidId, type: 'earn', points: pts, reason });
    } catch (err) {
        console.error(err);
        showToast('加分失败，请重试！', 'error');
        return;
    }
    showToast(`${kidName} 获得 +${pts} 积分 🎉`, 'success');
    updateEarnPointsDisplay();
}

// 自定义任务弹窗
let selectedTaskIcon = '✨';

function openAddTaskModal() {
    const modal = document.getElementById('addTaskModal');
    if (modal) { modal.classList.add('active'); initTaskIconSelector(); }
}

function closeAddTaskModal() {
    const modal = document.getElementById('addTaskModal');
    if (modal) modal.classList.remove('active');
    document.getElementById('addTaskForm')?.reset();
    selectedTaskIcon = '✨';
}

function initTaskIconSelector() {
    const selector = document.getElementById('taskIconSelector');
    if (!selector) return;
    selectedTaskIcon = '✨';
    selector.querySelectorAll('.avatar-option').forEach(option => {
        option.classList.toggle('selected', option.dataset.icon === selectedTaskIcon);
        option.onclick = () => {
            selector.querySelectorAll('.avatar-option').forEach(o => o.classList.remove('selected'));
            option.classList.add('selected');
            selectedTaskIcon = option.dataset.icon;
        };
    });
}

async function addCustomTask() {
    const reason = document.getElementById('taskReason').value.trim();
    const points = parseInt(document.getElementById('taskPoints').value);
    if (!reason || !points || points <= 0) { showToast('请填写完整信息！', 'warn'); return; }

    try {
        await dataManager.addCustomTask({ icon: selectedTaskIcon, reason, points });
    } catch (err) {
        console.error(err);
        showToast('任务添加失败，请重试！', 'error');
        return;
    }
    showToast('自定义任务添加成功！', 'success');
    closeAddTaskModal();
    const customTasks = await dataManager.getCustomTasks();
    renderQuickTasks(customTasks, 'customTasks', true);
}

async function updateEarnPointsDisplay() {
    const kidId = document.getElementById('quickKidSelect')?.value;
    const display = document.getElementById('earnAvailablePoints');
    if (!display) return;
    if (kidId) {
        const kid = await dataManager.getKid(kidId);
        display.textContent = kid ? kid.totalPoints : 0;
    } else {
        display.textContent = '--';
    }
}

// ============================================================
// 兑换页
// ============================================================
async function initRedeemPage() {
    const kids = await dataManager.getKids();
    populateKidSelect('redeemKidSelect', kids, false, true);

    const preset = await dataManager.getRewards();
    const custom = await dataManager.getCustomRewards();
    renderRewardButtons(preset, 'presetRewards', false);
    renderRewardButtons(custom, 'customRewards', true);

    document.getElementById('redeemKidSelect')?.addEventListener('change', updateKidPointsDisplay);
    updateKidPointsDisplay();

    document.getElementById('addRewardForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        await addCustomReward();
    });
}

async function renderRewardButtons(rewards, containerId, isCustom) {
    const container = document.getElementById(containerId);
    if (!container) return;

    const custom = await getCustomRewardPoints();
    const isEdit = !isCustom && editPresetRewards;

    let html = rewards.map((reward) => {
        // 自定义奖励用自身 points；预设奖励从此前的自定覆盖表读取
        const pts = isCustom ? reward.points : (custom[reward.name] || reward.points);
        if (isEdit) {
            return `
                <div class="task-btn" style="cursor:default;">
                    <span class="task-icon">${reward.icon || '🎁'}</span>
                    <span class="task-reason">${esc(reward.name)}</span>
                    <input class="task-pts-input" type="number" min="1" value="${pts}"
                           data-reason="${esc(reward.name)}" style="border-color:var(--redeem);">
                </div>`;
        }
        if (isCustom) {
            return `
                <div class="task-btn add-reward-btn" data-reward-id="${esc(reward.id)}" data-reward-name="${esc(reward.name)}" data-reward-points="${pts}" style="position:relative;cursor:pointer;">
                    <span class="task-icon">${reward.icon || '🎁'}</span>
                    <span class="task-reason">${esc(reward.name)}</span>
                    <span class="task-points redeem-pts">${pts} 分</span>
                    <span class="task-del-btn" data-del-reward-id="${esc(reward.id)}" title="删除">✕</span>
                </div>`;
        }
        return `
            <button class="task-btn" data-reward-id="${esc(reward.id)}" data-reward-name="${esc(reward.name)}" data-reward-points="${pts}">
                <span class="task-icon">${reward.icon || '🎁'}</span>
                <span class="task-reason">${esc(reward.name)}</span>
                <span class="task-points redeem-pts">${pts} 分</span>
            </button>`;
    }).join('');

    if (isCustom && !isEdit) {
        html += `
            <button class="task-btn add-reward-btn" onclick="openAddRewardModal()">
                <span class="plus-icon">➕</span>
                <span>添加奖励</span>
            </button>`;
    }

    container.innerHTML = html;

    // 事件委托：处理兑换与删除自定义奖励
    if (!isEdit) {
        container.onclick = async (e) => {
            const del = e.target.closest('.task-del-btn');
            if (del && del.dataset.delRewardId != null) {
                e.stopPropagation();
                await deleteCustomRewardItem(del.dataset.delRewardId);
                return;
            }
            const btn = e.target.closest('.task-btn[data-reward-id]');
            if (btn && btn.dataset.rewardId) {
                await quickRedeem(btn.dataset.rewardId, btn.dataset.rewardName, parseInt(btn.dataset.rewardPoints || '0', 10));
            }
        };
    } else {
        container.onclick = null;
    }
}

async function quickRedeem(rewardId, name, points) {
    const kidId = document.getElementById('redeemKidSelect')?.value;
    if (!kidId) { showToast('请先选择宝贝！', 'warn'); return; }

    const kid = await dataManager.getKid(kidId);
    const kidName = kid ? kid.name : '宝贝';
    const maxPoints = kid ? kid.totalPoints : 0;
    // 分值由渲染层传入（已含预设覆盖），不再二次查覆盖
    const pts = Math.max(parseInt(points, 10) || 0, 0);

    if (pts > maxPoints) {
        showToast(`积分不足！${kidName}只有 ${maxPoints} 分，需要 ${pts} 分`, 'error', 3000);
        return;
    }

    const ok = await showConfirm({
        icon: '🎁',
        title: '确认兑换',
        message: `<strong>${esc(kidName)}</strong> 兑换「${esc(name)}」<br>消耗 <strong style="color:var(--redeem-dark)">${pts}</strong> 积分`,
        confirmText: '确认兑换',
    });
    if (!ok) return;

    try {
        await dataManager.addTransaction({ kidId, type: 'redeem', points: -pts, reason: `兑换：${name}` });
    } catch (err) {
        // 本地模式余额保护或服务器返回失败时会走到这里
        console.error(err);
        showToast(`兑换失败，请重试！${err && err.message === 'insufficient points' ? '积分不足' : ''}`, 'error', 3000);
        return;
    }
    showToast(`兑换成功！${name} 🎉`, 'success');
    updateKidPointsDisplay();
}

// 自定义奖励
let selectedRewardIcon = '🎁';

function openAddRewardModal() {
    const modal = document.getElementById('addRewardModal');
    if (modal) { modal.classList.add('active'); initRewardIconSelector(); }
}

function closeAddRewardModal() {
    const modal = document.getElementById('addRewardModal');
    if (modal) modal.classList.remove('active');
    document.getElementById('addRewardForm')?.reset();
    selectedRewardIcon = '🎁';
}

function initRewardIconSelector() {
    const selector = document.getElementById('rewardIconSelector');
    if (!selector) return;
    selectedRewardIcon = '🎁';
    selector.querySelectorAll('.avatar-option').forEach(option => {
        option.classList.toggle('selected', option.dataset.icon === selectedRewardIcon);
        option.onclick = () => {
            selector.querySelectorAll('.avatar-option').forEach(o => o.classList.remove('selected'));
            option.classList.add('selected');
            selectedRewardIcon = option.dataset.icon;
        };
    });
}

async function addCustomReward() {
    const name = document.getElementById('rewardName').value.trim();
    const points = parseInt(document.getElementById('rewardPoints').value);
    if (!name || !points || points <= 0) { showToast('请填写完整信息！', 'warn'); return; }

    try {
        await dataManager.addCustomReward({ name, icon: selectedRewardIcon, points, description: '自定义奖励' });
    } catch (err) {
        console.error(err);
        showToast('奖励添加失败，请重试！', 'error');
        return;
    }
    showToast('自定义奖励添加成功！', 'success');
    closeAddRewardModal();

    const preset = await dataManager.getRewards();
    const custom = await dataManager.getCustomRewards();
    renderRewardButtons(preset, 'presetRewards', false);
    renderRewardButtons(custom, 'customRewards', true);
}

async function updateKidPointsDisplay() {
    const kidId = document.getElementById('redeemKidSelect')?.value;
    const display = document.getElementById('availablePoints');
    if (!display) return;
    if (kidId) {
        const kid = await dataManager.getKid(kidId);
        display.textContent = kid ? kid.totalPoints : 0;
    } else {
        display.textContent = '--';
    }
}

// ============================================================
// 历史记录页
// ============================================================
async function initHistoryPage() {
    const kids = await dataManager.getKids();
    populateKidSelect('historyKidFilter', kids, true);
    populateTypeFilter();
    await loadHistory();
    document.getElementById('historyKidFilter')?.addEventListener('change', loadHistory);
    document.getElementById('historyTypeFilter')?.addEventListener('change', loadHistory);
}

function populateTypeFilter() {
    const select = document.getElementById('historyTypeFilter');
    if (!select) return;
    select.innerHTML = `
        <option value="">全部类型</option>
        <option value="earn">✨ 获得积分</option>
        <option value="redeem">🎁 兑换奖励</option>
        <option value="pet">🐾 宠物</option>`;
}

// 是否宠物相关流水（喂养/抚摸/买装扮），供记录页"宠物"分类筛选与展示
// 后端投喂/抚摸/装扮流水 reason 固定以「喂X：」「抚摸宠物：」「买装扮：」开头
function isPetTx(tx) {
    const r = tx.reason || '';
    return /^(喂.+：|抚摸宠物：|买装扮：)/.test(r) || r.includes('宠物');
}
// 记录页类型筛选匹配
function matchTxType(tx, filter) {
    if (!filter) return true;
    if (filter === 'pet') return isPetTx(tx);
    // 赚分/兑换分类排除宠物流水，避免与"宠物"分类重复
    return tx.type === filter && !isPetTx(tx);
}

async function loadHistory() {
    const kidFilter  = document.getElementById('historyKidFilter')?.value;
    const typeFilter = document.getElementById('historyTypeFilter')?.value;
    const transactions = await dataManager.getTransactions();
    const kids = await dataManager.getKids();

    let filtered = transactions.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
    if (kidFilter) filtered = filtered.filter(t => t.kidId === kidFilter);
    filtered = filtered.filter(t => matchTxType(t, typeFilter));

    renderHistoryTable(filtered, kids);
}

function renderHistoryTable(transactions, kids) {
    const container = document.getElementById('historyTable');
    if (!container) return;

    if (transactions.length === 0) {
        container.innerHTML = '<div class="empty-state"><div class="icon">📋</div><p>暂无记录</p></div>';
        return;
    }

    const kidMap = {};
    kids.forEach(k => kidMap[k.id] = k);

    container.innerHTML = `
        <div class="table-wrapper">
        <table class="history-table">
            <thead>
                <tr>
                    <th>日期</th>
                    <th>宝贝</th>
                    <th>类型</th>
                    <th>原因</th>
                    <th>积分</th>
                </tr>
            </thead>
            <tbody>
                ${transactions.map(tx => {
                    const pts = tx.points > 0 ? `+${tx.points}` : tx.points;
                    const color = tx.points > 0 ? 'var(--earn-dark)' : 'var(--redeem-dark)';
                    const kid = kidMap[tx.kidId];
                    const avatarCell = !kid ? '' : isImageAvatar(kid.avatar)
                        ? `<img class="avatar-img avatar-mini" src="${kid.avatar}" alt="">`
                        : (kid.avatar || '🧒');
                    const kidName = kid ? `${avatarCell} ${esc(kid.name)}` : '未知';
                    const isPet = isPetTx(tx);
                    const badge = isPet
                        ? `<span class="badge badge-pet">🐾 宠物</span>`
                        : tx.type === 'earn'
                            ? `<span class="badge badge-earn">✨ 获得</span>`
                            : `<span class="badge badge-redeem">🎁 兑换</span>`;
                    return `
                    <tr>
                        <td>${esc(tx.date)}</td>
                        <td>${kidName}</td>
                        <td>${badge}</td>
                        <td>${esc(tx.reason)}</td>
                        <td style="font-weight:700;color:${color}">${pts}</td>
                    </tr>`;
                }).join('')}
            </tbody>
        </table>
        </div>`;
}

// ============================================================
// 宠物页 2.0 —— 行为驱动养成（借鉴 Habitica / OpenChore / PixelPet）
//   · 9 阶 AI 定制进化形象 img/pet/stages/stage1-9.png（同一只小龙猫，每阶造型不同）
//   · 服务端按天推进心情/饱食，前端只渲染 mood(0躲起来~4超开心)
//   · 食物三档、成长日记、图鉴收集、装扮商店、暂停模式(免打理)
// ============================================================
const PURR_REWARD = 10;          // 每日抚摸奖励积分（与 server.py PURR_REWARD 一致）
const MAX_PET_LEVEL = 9;
const PET_STAGE_NAMES = ['神秘蛋', '破壳新生', '幼年小可爱', '成长中', '元气满满',
                         '华丽绽放', '展翅翱翔', '小神龙', '传说神龙'];
// 九阶专属状态：索引 i = 等级-1，有且仅有 9 个、与阶段一一对应（与服务端 PET_STAGE_STATES 一致）
const PET_STAGE_STATES = [
    { icon: '🥚', name: '安睡中',   text: '蛋里传来轻微的呼噜声，正在安静孵化' },
    { icon: '🐣', name: '初醒',     text: '刚刚破壳，正好奇地打量这个世界' },
    { icon: '🍼', name: '萌新期',   text: '蹒跚学步，最爱黏着你撒娇' },
    { icon: '🌱', name: '快长个',   text: '食欲旺盛，每天都在悄悄长大' },
    { icon: '⚡', name: '活蹦乱跳', text: '精力充沛，一刻也闲不下来' },
    { icon: '🌸', name: '绽放期',   text: '毛发焕然一新，漂亮得发光' },
    { icon: '🪽', name: '试翼中',   text: '翅膀日渐有力，随时想飞给你看' },
    { icon: '🔥', name: '龙形初显', text: '小神龙雏形已现，气势不凡' },
    { icon: '👑', name: '至高传说', text: '终极形态！荣耀与温柔的化身' },
];
// 等级 → 阶段（夹取 1..9，任何脏数据都不会越界/错位）
function petStage(lv) { return Math.min(Math.max(Math.round(lv) || 1, 1), 9); }
// 阶段主状态文案：阶段状态优先（服务端字段），异常心情（饿/躲起来）作为后缀
function petStatusText(pet) {
    const st = PET_STAGE_STATES[petStage(pet.stage ?? pet.level) - 1];
    const m = mood(pet);
    let suffix = '';
    if (m === 0) suffix = `　🙈 已经 ${pet.daysIdle || 0} 天没人陪，躲起来了…`;
    else if (m === 1) suffix = '　😞 有点饿了，喂点吃的会好起来';
    return { icon: st.icon, name: st.name, text: st.text + suffix };
}

// 本地日期 YYYY-MM-DD
function localTodayStr() {
    const d = new Date();
    const pad = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// 渲染一只宠物的"形象"：9 阶独立进化图 + 心情动画
function petHeroHTML(pet, { locked = false } = {}) {
    const lv = petStage(locked ? pet._lockLevel : pet.level);   // 统一夹取 1..9，图/名/样式三者一致
    const mood = locked ? 3 : (pet.mood ?? 3);
    const moodCls = locked ? 'mood-3' : `mood-${mood}`;
    const hideClass = (!locked && mood === 0) ? ' is-hiding' : '';
    const src = `img/pet/stages/stage${lv}.png`;
    const img = `<img class="pet-mascot stage-img lv${lv} ${locked ? 'silhouette' : ''}" src="${src}"
        alt="${esc(PET_STAGE_NAMES[lv - 1])}" loading="lazy" />`;
    return `<div class="pet-hero ${moodCls}${hideClass} ${locked ? 'locked' : ''}" data-lv="${lv}" id="${locked ? '' : 'petHero'}" title="Lv.${lv} ${esc(PET_STAGE_NAMES[lv - 1])} · ${esc(PET_STAGE_STATES[lv - 1].name)}">
        <div class="pet-hero-inner">
            ${lv === 9 && !locked ? '<span class="ov-glow"></span>' : ''}
            ${img}
        </div>
        ${locked ? '<div class="pet-lock">？</div>' : ''}
    </div>`;
}

// 状态条
function petBar(label, val, cls) {
    const v = Math.max(0, Math.min(100, val));
    return `<div class="pbar-row">
        <span class="pbar-label">${label}</span>
        <div class="pbar"><div class="pbar-fill ${cls}" style="width:${v}%"></div></div>
    </div>`;
}

// 进化进度：双线（照顾次数 + 亲密度）均达标才进化，显示还差多少
function petEvolveHTML(pet) {
    const level = petStage(pet.stage ?? pet.level);
    if (!pet.nextLevel) {
        return `<div class="pet-evolve maxed"><span class="ev-title">🏆 已进化到最终形态</span></div>`;
    }
    const care = pet.careCount || 0, inti = pet.intimacy || 0;
    const careIdx = level - 1;                     // 升到 level+1 的索引
    const careFrom = careIdx > 0 ? (pet.careReq || [])[careIdx - 1] || 0 : 0;
    const intiFrom = careIdx > 0 ? (pet.intiReq || [])[careIdx - 1] || 0 : 0;
    const careTo = (pet.careReq || [])[careIdx] || 0;
    const intiTo = (pet.intiReq || [])[careIdx] || 0;
    const pct = (from, to, cur) => to > from ? Math.min(100, Math.max(0, (cur - from) / (to - from) * 100)) : 100;
    return `<div class="pet-evolve">
        <div class="ev-title">⏳ 距离进化 <b>Lv.${pet.nextLevel}「${esc(pet.nextLevelName)}」</b></div>
        ${petBar(`🍼 照顾 ${care}/${careTo}`, pct(careFrom, careTo, care), 'bar-care')}
        ${petBar(`💞 亲密 ${inti}/${intiTo}`, pct(intiFrom, intiTo, inti), 'bar-intimacy')}
        <div class="ev-hint">${pet.careNeed > 0 ? `还差 ${pet.careNeed} 次照顾` : '照顾已达标 ✓'}　${pet.intiNeed > 0 ? `还差 ${pet.intiNeed} 点亲密度（喂食/喂水/抚摸/赚分都能攒）` : '亲密度已达标 ✓'}</div>
    </div>`;
}

async function initPetPage() {
    const kids = await dataManager.getKids();
    populateKidSelect('petKidSelect', kids, false, true);
    document.getElementById('petKidSelect')?.addEventListener('change', () => renderPetView());
    await renderPetView();
}

async function renderPetView() {
    const container = document.getElementById('petView');
    if (!container) return;
    const kidId = document.getElementById('petKidSelect')?.value;
    if (!kidId) {
        container.innerHTML = '<div class="empty-state"><div class="icon">🐾</div><p>先选一个宝贝，看看 TA 的宠物</p></div>';
        return;
    }
    const kids = await dataManager.getKids();
    const pet = (await dataManager.getPets()).find(p => p.kidId === kidId);
    const kid = kids.find(k => k.id === kidId);
    if (!kid) { container.innerHTML = ''; return; }

    if (!pet) {
        container.innerHTML = `
            <div class="pet-adopt-empty">
                <img class="pet-adopt-img" src="img/pet/stages/stage2.png" alt="小龙猫" />
                <p>${esc(kid.name)} 还没有伙伴，快去领养一只小龙猫吧！</p>
                <button class="btn btn-primary" style="margin-top:14px;" onclick="openPetModal()">🐣 领养宠物</button>
            </div>`;
        return;
    }

    const level = petStage(pet.stage ?? pet.level);
    const stageName = PET_STAGE_NAMES[level - 1];
    const status = petStatusText(pet);
    const today = localTodayStr();
    const wateredToday = pet.lastWaterDate === today;
    const purredToday = pet.lastPurrDate === today;
    const fedToday = pet.lastFeedDate === today;
    const denInfo = PET_DEN_CATALOG[pet.denCurrent] || null;

    // 图鉴九宫格（同一形象，锁定的做剪影）
    let album = '';
    for (let i = 1; i <= 9; i++) {
        const unlocked = i <= (pet.maxLevel || level);
        album += `<div class="album-cell ${unlocked ? 'unlocked' : 'locked'}">
            ${petHeroHTML({ _lockLevel: i, level: i, mood: 3 }, { locked: !unlocked })}
            <div class="album-name">${unlocked ? PET_STAGE_NAMES[i-1] : '未解锁'}</div>
        </div>`;
    }

    // 日记时间线
    const diary = (pet.diary || []).slice().reverse();
    const diaryHTML = diary.length
        ? diary.map(d => {
            let txt = d.text || '';
            if (d.type === 'evolve') txt = `🎉 进化到 Lv.${d.level}「${d.name}」`;
            else if (d.type === 'den') txt = d.text || '';
            return `<div class="diary-item"><span class="diary-date">${esc(d.t)}</span><span class="diary-text">${esc(txt)}</span></div>`;
        }).join('')
        : '<div class="diary-empty">还没有记录，点下方「📔 记录成长」写下第一个里程碑吧~</div>';

    container.innerHTML = `
        <div class="pet-card">
            ${petHeroHTML(pet)}
            <div class="pet-name-row">
                <span class="pet-name">${esc(pet.name)}</span>
                <span class="pet-level-badge">Lv.${level}</span>
            </div>
            <div class="pet-stage-name">${stageName}${denInfo ? ` · ${denInfo.emoji}${denInfo.name}` : ''}</div>
            <div class="pet-mood-text">${status.icon} <b>${esc(status.name)}</b> · ${esc(status.text)}</div>

            <div class="pet-bars">
                ${petBar('🍖 饱食度', pet.satiety, 'bar-satiety')}
            </div>

            ${petEvolveHTML(pet)}

            <div class="pet-foods">
                ${fedToday
                    ? `<div class="fed-today-tip">🍚 今天已经喂过饭啦，每天限喂 1 次，明天再来吧~</div>`
                    : Object.entries(PET_FOOD_CATALOG).map(([id, f]) => `
                    <button class="btn btn-food" data-feed="${id}" data-pet-id="${esc(pet.id)}" ${kid.totalPoints < f.cost ? 'disabled' : ''}>
                        <span class="femoji">${f.emoji}</span><span class="fname">${f.name}</span><span class="fcost">${f.cost}分</span>
                    </button>`).join('')}
            </div>

            <div class="pet-actions">
                <button class="btn btn-water" data-pet-water-id="${esc(pet.id)}" ${wateredToday ? 'disabled' : ''}>${wateredToday ? '💧 今日已喂水' : '💧 免费喂水'}</button>
                <button class="btn btn-purr" data-pet-purr-id="${esc(pet.id)}" ${purredToday ? 'disabled' : ''}>${purredToday ? '🤗 今日已摸' : `🤗 抚摸+${PURR_REWARD}分`}</button>
            </div>
            <div class="pet-tools">
                <button class="btn btn-mini" data-tool="den">🛖 装扮商店</button>
                <button class="btn btn-mini" data-tool="diary">📔 记录成长</button>
                <button class="btn btn-mini ${pet.paused ? 'active' : ''}" data-tool="pause">${pet.paused ? `⏸ 免打理至 ${esc(pet.pausedUntil||'')}` : '⏸ 旅行/生病免打理'}</button>
                <button class="btn btn-mini btn-del" data-tool="del">🗑️ 放弃</button>
            </div>

            <div class="pet-album-toggle" data-tool="album"><span>📚 进化图鉴</span><span class="toggle-arrow">▾</span></div>
            <div class="pet-album" id="petAlbum" hidden><div class="album-grid">${album}</div></div>

            <div class="pet-diary-toggle" data-tool="diaryList"><span>📖 成长日记</span><span class="toggle-arrow">▾</span></div>
            <div class="pet-diary" id="petDiary" hidden>${diaryHTML}</div>
        </div>`;

    // 事件
    container.onclick = async (e) => {
        const foodBtn = e.target.closest('[data-feed]');
        if (foodBtn && !foodBtn.disabled) { await feedPetAction(foodBtn.dataset.petId, foodBtn.dataset.feed); return; }
        const water = e.target.closest('[data-pet-water-id]');
        if (water && !water.disabled) { await waterPetAction(water.dataset.petWaterId); return; }
        const purr = e.target.closest('[data-pet-purr-id]');
        if (purr && !purr.disabled) { await purrPetAction(purr.dataset.petPurrId); return; }
        const tool = e.target.closest('[data-tool]');
        if (tool) {
            const t = tool.dataset.tool;
            if (t === 'album' || t === 'diaryList') {
                const box = document.getElementById(t === 'album' ? 'petAlbum' : 'petDiary');
                if (box) { box.hidden = !box.hidden; tool.querySelector('.toggle-arrow').textContent = box.hidden ? '▾' : '▴'; }
            } else if (t === 'den') { openDenModal(pet, kid.totalPoints); }
            else if (t === 'diary') { openDiaryModal(pet); }
            else if (t === 'pause') { await togglePause(pet); }
            else if (t === 'del') { await confirmDeletePet(pet.id); }
        }
    };
}
// mood 取值辅助（防止 pet.mood 未定义）
function mood(pet) { return (pet && typeof pet.mood === 'number') ? pet.mood : 3; }

// 庆祝动画（进化 / 解锁）
function celebrate(text) {
    let fx = document.getElementById('celebrateFx');
    if (!fx) {
        fx = document.createElement('div');
        fx.id = 'celebrateFx';
        fx.className = 'celebrate-fx';
        document.body.appendChild(fx);
    }
    fx.innerHTML = text;
    fx.classList.add('show');
    // 撒彩带
    for (let i = 0; i < 18; i++) {
        const s = document.createElement('span');
        s.className = 'confetti';
        s.textContent = ['🎉','✨','⭐','🎊','💛','💫'][i % 6];
        s.style.left = Math.random() * 100 + 'vw';
        s.style.animationDelay = (Math.random() * 0.5) + 's';
        s.style.animationDuration = (1.2 + Math.random() * 1.2) + 's';
        fx.appendChild(s);
    }
    setTimeout(() => fx.classList.remove('show'), 2600);
    setTimeout(() => { fx.querySelectorAll('.confetti').forEach(c => c.remove()); }, 2600);
}
function bouncePetFace() {
    const hero = document.getElementById('petHero') || document.getElementById('petFace');
    if (hero) { hero.classList.remove('bounce'); void hero.offsetWidth; hero.classList.add('bounce'); }
}

// 喂养（三档食物）
async function feedPetAction(petId, foodId) {
    const food = PET_FOOD_CATALOG[foodId];
    const kidId = document.getElementById('petKidSelect')?.value;
    if (!kidId || !food) { showToast('请先选择宝贝！', 'warn'); return; }
    const kids = await dataManager.getKids();
    const kid = kids.find(k => k.id === kidId);
    if (!kid || kid.totalPoints < food.cost) {
        showToast(`积分不足！${food.name}需要 ${food.cost} 分`, 'error', 3000); return;
    }
    const before = (await dataManager.getPets()).find(p => p.id === petId);
    const beforeLevel = before ? before.level : 0;
    let res;
    try { res = await dataManager.feedPet(petId, foodId); }
    catch (err) {
        showToast(err && err.message === 'insufficient points' ? '积分不足，喂食失败！' : (err && err.message || '喂食失败，请重试'), 'error', 3000);
        return;
    }
    bouncePetFace();
    await renderPetView();
    const after = (await dataManager.getPets()).find(p => p.id === petId);
    const evolved = res.evolved || (after && after.level > beforeLevel ? after.level : null);
    if (evolved) celebrate(`进化成功！<br>${PET_STAGE_NAMES[Math.min(evolved,9)-1]}`);
    else showToast(`${food.emoji} ${before.name} 吃得好开心~`, 'success');
}

// 喂水
async function waterPetAction(petId) {
    const before = (await dataManager.getPets()).find(p => p.id === petId);
    const beforeLevel = before ? before.level : 0;
    let res;
    try { res = await dataManager.waterPet(petId); }
    catch (err) {
        const done = err && err.message === 'already watered today';
        showToast(done ? '今天已经喂过水啦，明天再来~' : (err && err.message || '喂水失败'), done ? 'warn' : 'error', 3000);
        await renderPetView(); return;
    }
    bouncePetFace();
    await renderPetView();
    const after = (await dataManager.getPets()).find(p => p.id === petId);
    const evolved = res.evolved || (after && after.level > beforeLevel ? after.level : null);
    if (evolved) celebrate(`进化成功！<br>${PET_STAGE_NAMES[Math.min(evolved,9)-1]}`);
    else showToast(`${before.name} 咕咚咕咚喝饱啦~ 💧`, 'success');
}

// 抚摸
async function purrPetAction(petId) {
    const before = (await dataManager.getPets()).find(p => p.id === petId);
    const beforeLevel = before ? before.level : 0;
    let res;
    try { res = await dataManager.purrPet(petId); }
    catch (err) {
        const done = err && err.message === 'already petted today';
        showToast(done ? '今天已经摸过啦，明天再来~' : (err && err.message || '抚摸失败'), done ? 'warn' : 'error', 3000);
        await renderPetView(); return;
    }
    bouncePetFace();
    await renderPetView();
    const after = (await dataManager.getPets()).find(p => p.id === petId);
    const evolved = res.evolved || (after && after.level > beforeLevel ? after.level : null);
    if (evolved) celebrate(`进化成功！<br>${PET_STAGE_NAMES[Math.min(evolved,9)-1]}`);
    else showToast(`${before.name} 被摸得咕噜咕噜~ +${PURR_REWARD} 分 🤗`, 'success');
}

// 暂停模式（家长控制，旅游/生病免打理）
async function togglePause(pet) {
    if (pet.paused) {
        await dataManager.setPetPause(pet.id, '');
        showToast('已恢复日常打理', 'info'); await renderPetView(); return;
    }
    const ok = await showConfirm({ icon: '⏸', title: '开启免打理',
        message: '旅游或生病期间开启，宠物不会挨饿、不会躲起来。<br>默认免打理 <b>7 天</b>，到期自动恢复。',
        confirmText: '开启 7 天' });
    if (!ok) return;
    const d = new Date(); d.setDate(d.getDate() + 7);
    const pad = n => String(n).padStart(2, '0');
    const until = `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;
    await dataManager.setPetPause(pet.id, until);
    showToast(`已开启免打理至 ${until}`, 'success');
    await renderPetView();
}

// 记录成长日记
let _diaryPetId = null;
function openDiaryModal(pet) { _diaryPetId = pet.id; document.getElementById('diaryModal')?.classList.add('active'); document.getElementById('diaryText')?.focus(); }
function closeDiaryModal() { document.getElementById('diaryModal')?.classList.remove('active'); const t = document.getElementById('diaryText'); if (t) t.value = ''; }
document.getElementById('diaryForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = (document.getElementById('diaryText')?.value || '').trim();
    if (!text) { showToast('写点什么再保存吧~', 'warn'); return; }
    try { await dataManager.addPetDiary(_diaryPetId, text); }
    catch (err) { showToast('保存失败，请重试', 'error'); return; }
    closeDiaryModal(); showToast('成长日记已记录 📔', 'success'); await renderPetView();
});

// 装扮商店
let _denPet = null;
function openDenModal(pet, kidPoints) {
    _denPet = pet;
    const box = document.getElementById('denList');
    if (box) {
        box.innerHTML = Object.entries(PET_DEN_CATALOG).map(([id, d]) => {
            const owned = (pet.denOwned || []).includes(id);
            const worn = pet.denCurrent === id;
            const afford = (typeof kidPoints === 'number') ? kidPoints : 9999;
            return `<div class="den-item ${worn ? 'worn' : ''}">
                <div class="den-emoji">${d.emoji}</div>
                <div class="den-info"><div class="den-name">${d.name}</div><div class="den-price">${owned ? '已拥有' : d.price + ' 分'}</div></div>
                ${worn ? '<span class="den-tag">使用中</span>'
                       : owned ? `<button class="btn btn-mini den-btn" data-den-action="equip" data-den="${id}">穿上</button>`
                               : `<button class="btn btn-mini btn-buy den-btn" data-den-action="buy" data-den="${id}" ${afford < d.price ? 'disabled' : ''}>${afford < d.price ? '积分不足' : '购买'}</button>`}
            </div>`;
        }).join('');
        box.querySelectorAll('.den-btn').forEach(b => b.onclick = () => buyOrEquipDen(b.dataset.denAction, b.dataset.den, b.disabled));
    }
    document.getElementById('denModal')?.classList.add('active');
}
function closeDenModal() { document.getElementById('denModal')?.classList.remove('active'); }
async function buyOrEquipDen(action, den, disabled) {
    if (disabled) return;
    try { await dataManager.petDen(_denPet.id, action, den); }
    catch (err) { showToast(err && err.message === 'insufficient points' ? '积分不足，无法购买' : (err.message || '操作失败'), 'error'); return; }
    showToast(action === 'buy' ? '买到新装扮啦，已穿上！🎊' : '换好装扮啦~', 'success');
    if (action === 'buy') celebrate('新装扮解锁！');
    closeDenModal(); await renderPetView();
}

// 领养弹窗
let selectedPetSpecies = '🐱';
function openPetModal() { const m = document.getElementById('adoptPetModal'); if (m) { m.classList.add('active'); initPetSpeciesSelector(); } }
function closePetModal() { document.getElementById('adoptPetModal')?.classList.remove('active'); document.getElementById('adoptPetForm')?.reset(); selectedPetSpecies = '🐱'; }
function initPetSpeciesSelector() {
    const selector = document.getElementById('petSpeciesSelector');
    if (!selector) return;
    selectedPetSpecies = '🐱';
    selector.querySelectorAll('.avatar-option').forEach(o => {
        o.classList.toggle('selected', o.dataset.avatar === selectedPetSpecies);
        o.onclick = () => { selector.querySelectorAll('.avatar-option').forEach(x => x.classList.remove('selected')); o.classList.add('selected'); selectedPetSpecies = o.dataset.avatar; };
    });
}
document.getElementById('adoptPetForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const kidId = document.getElementById('petKidSelect')?.value;
    if (!kidId) { showToast('请先选择宝贝！', 'warn'); return; }
    const name = document.getElementById('petName').value.trim();
    if (!name) { showToast('请给宠物起个名字！', 'warn'); return; }
    try { await dataManager.adoptPet({ kidId, name, avatar: selectedPetSpecies }); }
    catch (err) { showToast('领养失败：' + (err.message || '请重试'), 'error'); return; }
    closePetModal(); celebrate('领养成功！<br>好好照顾它哦'); await renderPetView();
});

// 放弃宠物
async function confirmDeletePet(petId) {
    const pet = (await dataManager.getPets()).find(p => p.id === petId);
    const ok = await showConfirm({ icon: '🗑️', title: '放弃宠物',
        message: `确定要放弃「${pet ? esc(pet.name) : '宠物'}」吗？<br>它的成长进度和装扮都不会保留哦！`,
        confirmText: '放弃', danger: true });
    if (!ok) return;
    try { await dataManager.deletePet(petId); }
    catch (err) { showToast('操作失败，请重试！', 'error'); return; }
    showToast('已放弃宠物', 'info'); await renderPetView();
}

// ============================================================
// 我的页
// ============================================================
async function initMinePage() {
    renderAccountSection();
    const kids = await dataManager.getKids();
    renderKidsManageList(kids);
    const stats = await dataManager.getStats();
    renderStats(stats);
}

// ============================================================
// 账户区（当前账号 / 修改密码 / 退出登录）
// ============================================================
function renderAccountSection() {
    const nameEl = document.getElementById('accountName');
    if (!nameEl) return;
    const user = (typeof Auth !== 'undefined') ? Auth.getUser() : null;
    nameEl.textContent = user ? user.username : '未登录';
}
function openPasswordModal() {
    document.getElementById('passwordModal')?.classList.add('active');
    document.getElementById('oldPassword')?.focus();
}
function closePasswordModal() {
    document.getElementById('passwordModal')?.classList.remove('active');
    document.getElementById('passwordForm')?.reset();
}
async function submitChangePassword() {
    const oldPwd = document.getElementById('oldPassword').value;
    const newPwd = document.getElementById('newPassword').value;
    const confirmPwd = document.getElementById('confirmPassword').value;
    if (!oldPwd || !newPwd) { showToast('请填写完整密码', 'error'); return; }
    if (newPwd !== confirmPwd) { showToast('两次输入的新密码不一致', 'error'); return; }
    try {
        await Auth.changePassword(oldPwd, newPwd);
        closePasswordModal();
        showToast('密码已修改', 'success');
    } catch (err) {
        showToast((err && err.message) || '修改失败，请重试', 'error', 2800);
    }
}
async function logoutAccount() {
    const ok = await showConfirm({
        icon: '👋', title: '退出登录', message: '确定要退出当前账号吗？',
        confirmText: '退出', danger: true,
    });
    if (!ok) return;
    await Auth.logout();
}

function renderKidsManageList(kids) {
    const container = document.getElementById('kidsManageList');
    if (!container) return;

    if (kids.length === 0) {
        container.innerHTML = '<div class="empty-state"><div class="icon">👶</div><p>还没有添加宝贝</p></div>';
        return;
    }

    container.innerHTML = kids.map(kid => `
        <div class="kid-manage-row">
            ${kidAvatarHtml(kid, 'kid-avatar')}
            <div class="kid-info">
                <div class="kid-name">${esc(kid.name)}</div>
                <div class="kid-pts">🏆 ${kid.totalPoints} 积分</div>
            </div>
            <button onclick="openChangeAvatarModal('${esc(kid.id)}')" class="btn-avatar-ghost" title="更换头像">📷</button>
            <button onclick="openDeleteKidModal('${esc(kid.id)}')" class="btn-danger-ghost" title="删除宝贝">🗑️</button>
        </div>`).join('');
}

function renderStats(stats) {
    const statsGrid = document.getElementById('statsGrid');
    if (statsGrid) {
        statsGrid.innerHTML = `
            <div class="stat-card">
                <div class="value">${stats.totalKids}</div>
                <div class="label">宝贝数量</div>
            </div>
            <div class="stat-card">
                <div class="value">${stats.totalEarned}</div>
                <div class="label">累计获得积分</div>
            </div>
            <div class="stat-card">
                <div class="value">${stats.totalRedeemed}</div>
                <div class="label">累计兑换积分</div>
            </div>
            <div class="stat-card">
                <div class="value">${stats.totalTransactions}</div>
                <div class="label">交易记录数</div>
            </div>`;
    }

    const kidStatsContainer = document.getElementById('kidStats');
    if (kidStatsContainer) {
        const kidStats = Object.values(stats.kidStats);
        if (kidStats.length === 0) {
            kidStatsContainer.innerHTML = '<div class="empty-state"><p>暂无数据</p></div>';
        } else {
            kidStatsContainer.innerHTML = `
                <div class="table-wrapper">
                <table class="history-table">
                    <thead>
                        <tr><th>宝贝</th><th>获得积分</th><th>兑换积分</th><th>当前余额</th></tr>
                    </thead>
                    <tbody>
                        ${kidStats.map(s => `
                        <tr>
                            <td>${s.name}</td>
                            <td style="color:var(--earn-dark);font-weight:600;">${s.earned}</td>
                            <td style="color:var(--redeem-dark);font-weight:600;">${s.redeemed}</td>
                            <td style="font-weight:700;color:${s.balance >= 0 ? 'var(--earn-dark)' : 'var(--danger)'};">${s.balance}</td>
                        </tr>`).join('')}
                    </tbody>
                </table>
                </div>`;
        }
    }

    // 最近7天活动 柱状图（分组柱状图）
    // v3.0 修复：改为「分组柱状图」——同一天内 赚取(橙) 与 兑换(粉) 各占一根独立柱子并排绘制，
    // 高度各自独立缩放，互不叠加，可正确体现每天的赚取/兑换对应关系（不再堆叠相加）。
    const chartContainer = document.getElementById('dailyChart');
    if (chartContainer) {
        const PLOT_H = 160;                      // 绘图区高度（px，含坐标轴）
        // yMax 由「单日任一单项的最大值」决定，而非二者之和，避免单根柱子显示偏矮
        const maxSingle = Math.max(...stats.dailyData.map(d => Math.max(d.earn || 0, d.redeem || 0)), 1);
        const yMax = Math.max(Math.ceil(maxSingle / 10) * 10, 10);
        // 刻度档位（从上到下 5 档），与绘图区对齐
        const tickSteps = 4;
        const ticks = [];
        for (let i = 0; i <= tickSteps; i++) ticks.push(Math.round(yMax * (1 - i / tickSteps)));

        function h(v) { return (v > 0 ? Math.round(v / yMax * PLOT_H) : 0); }

        const bars = stats.dailyData.map(d => {
            const earn = d.earn || 0;
            const redeem = d.redeem || 0;
            return {
                date: d.date.slice(5),
                earn, redeem,
                earnH: h(earn),
                redeemH: h(redeem),
                hasData: earn > 0 || redeem > 0
            };
        });

        chartContainer.innerHTML = `
            <div style="overflow:hidden;">
                <!-- 顶栏：Y 轴刻度（含坐标轴） -->
                <div style="display:flex;">
                    <div style="display:flex;flex-direction:column;justify-content:space-between;
                                height:${PLOT_H}px;padding:0 6px 0 0;text-align:right;flex-shrink:0;box-sizing:border-box;">
                        ${ticks.map(t => `<span style="font-size:10px;color:var(--text-muted);line-height:1;">${t}</span>`).join('')}
                    </div>
                    <!-- 分组绘图区：每根柱子绝对定位，按从左到右依次排布 -->
                    <div style="flex:1;min-width:0;position:relative;height:${PLOT_H}px;
                                border-left:1px solid var(--border);border-bottom:1px solid var(--border);
                                padding:0 2px;box-sizing:border-box;">
                        ${bars.map((b, i) => `
                            <div style="position:absolute;bottom:0;top:0;left:calc(${(i * 100 / bars.length)}% + 3px);right:calc(${100 - ((i + 1) * 100 / bars.length)}% + 3px);
                                        display:${b.hasData ? 'block' : 'none'};">
                                <!-- 容器内有上下限，用 flex 底部对齐两列独立柱 -->
                                <div style="position:absolute;bottom:0;top:0;left:0;right:0;display:flex;align-items:flex-end;justify-content:space-evenly;gap:2px;">
                                    ${b.earn > 0 ? `
                                    <div style="flex:1;max-width:35%;background:linear-gradient(180deg,#38BDF8,#0EA5E9);
                                                border-radius:3px 3px 0 0;height:${b.earnH}px;
                                                transition:height .3s;" title="赚取 +${b.earn}"></div>` : `
                                    <div style="flex:1;max-width:35%;visibility:hidden;"></div>`}
                                    ${b.redeem > 0 ? `
                                    <div style="flex:1;max-width:35%;background:linear-gradient(180deg,#818CF8,#6366F1);
                                                border-radius:3px 3px 0 0;height:${b.redeemH}px;
                                                transition:height .3s;" title="兑换 -${b.redeem}"></div>` : `
                                    <div style="flex:1;max-width:35%;visibility:hidden;"></div>`}
                                </div>
                            </div>`).join('')}
                    </div>
                </div>
                <!-- 日期标签行 -->
                <div style="display:flex;gap:2px;margin-top:6px;padding-left:46px;box-sizing:border-box;">
                    ${bars.map(b => `
                        <div style="flex:1;min-width:0;text-align:center;overflow:hidden;">
                            <span style="font-size:10px;color:var(--text-muted);white-space:nowrap;">${b.date}</span>
                        </div>`).join('')}
                </div>
                <div style="display:flex;justify-content:center;gap:20px;margin-top:12px;">
                    <span style="font-size:12px;color:var(--earn-dark);display:flex;align-items:center;gap:4px;">
                        <span style="display:inline-block;width:10px;height:10px;background:var(--earn);border-radius:2px;"></span>赚取 +
                    </span>
                    <span style="font-size:12px;color:var(--redeem-dark);display:flex;align-items:center;gap:4px;">
                        <span style="display:inline-block;width:10px;height:10px;background:var(--redeem);border-radius:2px;"></span>兑换 -
                    </span>
                </div>
            </div>`;
    }
}

// ============================================================
// 辅助函数
// ============================================================
// HTML 转义，防止用户输入（昵称/任务名/奖励名/reason）破坏结构或造成 XSS
function esc(str) {
    return String(str == null ? '' : str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function populateKidSelect(selectId, kids, includeAll = false, selectFirst = false) {
    const select = document.getElementById(selectId);
    if (!select) return;
    let html = '';
    if (includeAll || !(selectFirst && kids.length > 0)) {
        html += includeAll ? '<option value="">全部宝贝</option>' : '<option value="">请先选择宝贝...</option>';
    }
    // 图片/预设头像无法在 <option> 内显示，只显示名字
    html += kids.map(k => {
        const av = isImageAvatar(k.avatar) ? '' : (k.avatar || '🧒');
        return `<option value="${esc(k.id)}">${av ? av + ' ' : ''}${esc(k.name)}</option>`;
    }).join('');
    select.innerHTML = html;
    // 有宝贝时默认选中第一个，无需手动选择
    if (selectFirst && kids.length > 0) select.value = kids[0].id;
}

// ============================================================
// 宝贝管理
// ============================================================
let selectedAvatar = AVATAR_DEFAULT;

function openAddKidModal() {
    const modal = document.getElementById('addKidModal');
    if (modal) { modal.classList.add('active'); initAvatarSelector(); }
}
function closeAddKidModal() {
    const modal = document.getElementById('addKidModal');
    if (modal) modal.classList.remove('active');
    document.getElementById('addKidForm')?.reset();
    selectedAvatar = AVATAR_DEFAULT;
    // 还原上传格并刷新选中态
    const upload = document.querySelector('#avatarSelector [data-avatar="upload"]');
    if (upload) upload.innerHTML = '📷';
    wireAvatarPicker('avatarSelector', 'addKidFile', () => selectedAvatar, v => selectedAvatar = v);
}

function initAvatarSelector() {
    selectedAvatar = AVATAR_DEFAULT;
    const upload = document.querySelector('#avatarSelector [data-avatar="upload"]');
    if (upload) upload.innerHTML = '📷';
    wireAvatarPicker('avatarSelector', 'addKidFile', () => selectedAvatar, v => selectedAvatar = v);
}

document.getElementById('addKidForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = document.getElementById('kidName').value.trim();
    if (!name) { showToast('请输入宝贝的名字！', 'warn'); return; }
    try {
        await dataManager.addKid({ name, avatar: selectedAvatar });
        showToast(`欢迎 ${name} 加入积分乐园！🎉`, 'success', 3000);
        closeAddKidModal();
        const path = window.location.pathname;
        if (path.includes('mine.html')) initMinePage();
        else initHomePage();
    } catch (err) {
        console.error(err);
        showToast('添加失败，请重试！', 'error');
    }
});

let currentDeleteKidId = null;

function openDeleteKidModal(kidId) {
    const modal   = document.getElementById('deleteKidModal');
    const nameSpan = document.getElementById('deleteKidName');
    if (!modal || !nameSpan) return;
    dataManager.getKids().then(kids => {
        const kid = kids.find(k => k.id === kidId);
        if (kid) {
            nameSpan.textContent = isImageAvatar(kid.avatar) ? kid.name : `${kid.avatar || '🧒'} ${kid.name}`;
            currentDeleteKidId = kidId;
            modal.classList.add('active');
        }
    });
}
function closeDeleteKidModal() {
    document.getElementById('deleteKidModal')?.classList.remove('active');
    currentDeleteKidId = null;
}
async function confirmDeleteKid() {
    if (!currentDeleteKidId) return;
    const ok = await dataManager.deleteKid(currentDeleteKidId);
    if (ok) {
        closeDeleteKidModal();
        showToast('宝贝已删除', 'info');
        initMinePage();
    } else {
        showToast('删除失败，请重试！', 'error');
    }
}

// ---------- 更换头像（支持 emoji / 本地图片） ----------
let changeAvatarState = { kidId: null, avatar: '' };

async function openChangeAvatarModal(kidId) {
    const modal = document.getElementById('changeAvatarModal');
    if (!modal) return;
    const kid = (await dataManager.getKids()).find(k => k.id === kidId);
    if (!kid) return;
    changeAvatarState = { kidId, avatar: kid.avatar || AVATAR_DEFAULT };
    // 当前是图片头像时，上传格直接显示原图缩略
    const upload = document.querySelector('#changeAvatarSelector [data-avatar="upload"]');
    if (upload) upload.innerHTML = isImageAvatar(changeAvatarState.avatar)
        ? `<img class="avatar-upload-preview" src="${changeAvatarState.avatar}" alt="头像">`
        : '📷';
    wireAvatarPicker('changeAvatarSelector', 'changeKidFile',
        () => changeAvatarState.avatar, v => changeAvatarState.avatar = v);
    modal.classList.add('active');
}
function closeChangeAvatarModal() {
    document.getElementById('changeAvatarModal')?.classList.remove('active');
    changeAvatarState = { kidId: null, avatar: '' };
}
async function confirmChangeAvatar() {
    if (!changeAvatarState.kidId) return;
    try {
        await dataManager.updateKidAvatar(changeAvatarState.kidId, changeAvatarState.avatar);
        showToast('头像已更新！', 'success');
        closeChangeAvatarModal();
        initMinePage();
    } catch (err) {
        console.error(err);
        showToast('更换头像失败，请重试！', 'error');
    }
}

// ============================================================
// 自定义任务/奖励删除
// ============================================================
async function deleteCustomTask(id) {
    const ok = await showConfirm({ icon: '🗑️', title: '删除任务', message: '确认删除此自定义任务？', confirmText: '删除', danger: true });
    if (!ok) return;
    await dataManager.deleteCustomTask(id);
    showToast('任务已删除', 'info');
    const customTasks = await dataManager.getCustomTasks();
    renderQuickTasks(customTasks, 'customTasks', true);
}

async function deleteCustomRewardItem(id) {
    const ok = await showConfirm({ icon: '🗑️', title: '删除奖励', message: '确认删除此自定义奖励？', confirmText: '删除', danger: true });
    if (!ok) return;
    await dataManager.deleteCustomReward(id);
    showToast('奖励已删除', 'info');
    const custom = await dataManager.getCustomRewards();
    renderRewardButtons(custom, 'customRewards', true);
}

// ============================================================
// 清空数据
// ============================================================
function openClearDataModal() {
    document.getElementById('clearDataModal')?.classList.add('active');
    document.getElementById('clearPassword')?.focus();
}
function closeClearDataModal() {
    document.getElementById('clearDataModal')?.classList.remove('active');
    document.getElementById('clearDataForm')?.reset();
}

document.getElementById('clearDataForm')?.addEventListener('submit', async function(e) {
    e.preventDefault();
    const pwd = document.getElementById('clearPassword').value;
    if (!pwd) { showToast('请输入登录密码', 'error'); return; }
    const pwdOk = await Auth.verifyPassword(pwd);
    if (!pwdOk) { showToast('密码错误！', 'error'); return; }

    const ok = await showConfirm({
        icon: '⚠️',
        title: '最后确认',
        message: '清空所有积分和交易记录？<br><strong>此操作不可撤销！</strong>',
        confirmText: '确认清空',
        danger: true,
    });
    if (!ok) return;

    await dataManager.clearTransactionData();
    closeClearDataModal();
    showToast('积分数据已清空', 'info');
    initMinePage();
});

// ============================================================
// 全局暴露
// ============================================================
window.showToast = showToast;
window.showConfirm = showConfirm;
window.quickAddPoints = quickAddPoints;
window.openAddTaskModal = openAddTaskModal;
window.closeAddTaskModal = closeAddTaskModal;
window.openPetModal = openPetModal;
window.closePetModal = closePetModal;
window.quickRedeem = quickRedeem;
window.openAddRewardModal = openAddRewardModal;
window.closeAddRewardModal = closeAddRewardModal;
window.deleteCustomTask = deleteCustomTask;
window.deleteCustomRewardItem = deleteCustomRewardItem;
window.openClearDataModal = openClearDataModal;
window.closeClearDataModal = closeClearDataModal;
window.openAddKidModal = openAddKidModal;
window.closeAddKidModal = closeAddKidModal;
window.openDeleteKidModal = openDeleteKidModal;
window.closeDeleteKidModal = closeDeleteKidModal;
window.confirmDeleteKid = confirmDeleteKid;
window.toggleEditPresetTasks = toggleEditPresetTasks;
window.openPasswordModal = openPasswordModal;
window.closePasswordModal = closePasswordModal;
window.submitChangePassword = submitChangePassword;
window.logoutAccount = logoutAccount;
window.toggleEditPresetRewards = toggleEditPresetRewards;
