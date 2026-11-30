// ============================================================
// 数据管理器 — SQLite API 模式
// 服务器模式：所有数据通过 REST API 存取
// 本地模式（file://）：使用 localStorage
// ============================================================
// 宠物商店目录（与 server.py PET_FOODS / PET_DENS 一致；本地回退用）
const PET_FOOD_CATALOG = {
    snack: { name: '小零食', emoji: '🍎', cost: 5, restore: 15 },
    meal:  { name: '营养餐', emoji: '🍖', cost: 10, restore: 30 },
    feast: { name: '豪华大餐', emoji: '🍱', cost: 20, restore: 60 },
};
const PET_DEN_CATALOG = {
    basket:    { name: '暖阳草窝', emoji: '🧺', price: 60 },
    igloo:     { name: '西瓜小冰屋', emoji: '🍉', price: 120 },
    castle:    { name: '云朵城堡', emoji: '🏰', price: 240 },
    spaceship: { name: '星际飞船', emoji: '🚀', price: 400 },
};

class DataManager {
    constructor() {
        this.isServer = window.location.protocol === 'http:' || window.location.protocol === 'https:';
    }

    // 本地模式：数据按登录账号分命名空间，实现多用户数据互不干扰
    get _lsPrefix() {
        let name = '';
        try {
            const u = (typeof Auth !== 'undefined') ? Auth.getUser() : null;
            if (u && u.username) name = encodeURIComponent(u.username) + '_';
        } catch (e) { }
        return 'kids_points_' + name;
    }

    // ---------- localStorage 工具（本地模式用）----------
    _lsGet(key) {
        try { return JSON.parse(localStorage.getItem(this._lsPrefix + key)); } catch (e) { return null; }
    }
    _lsSet(key, data) {
        try { localStorage.setItem(this._lsPrefix + key, JSON.stringify(data)); } catch (e) { }
    }

    // ---------- API 请求工具 ----------
    // 所有请求自动携带登录 token；401 时清理登录态并跳转登录页
    // 服务端返回 {"error": "..."} 时优先抛出该错误文本，便于前端精准提示
    async _apiError(resp, verb, path) {
        let msg = `API ${verb} ${path} → ${resp.status}`;
        try {
            const j = await resp.json();
            if (j && j.error) msg = j.error;
        } catch (_) { /* 非 JSON 响应，保留默认信息 */ }
        if (typeof Auth !== 'undefined') msg = Auth.translateError(msg);
        if (resp.status === 401) {
            if (typeof Auth !== 'undefined') Auth.handleUnauthorized(msg);
        }
        throw new Error(msg);
    }
    _headers(extra) {
        return (typeof Auth !== 'undefined') ? Auth.authHeaders(extra) : (extra || {});
    }
    async _apiGet(path) {
        const resp = await fetch('/api/' + path, { headers: this._headers() });
        if (!resp.ok) return this._apiError(resp, 'GET', path);
        return resp.json();
    }
    async _apiPost(path, body) {
        const resp = await fetch('/api/' + path, {
            method: 'POST',
            headers: this._headers({ 'Content-Type': 'application/json' }),
            body: JSON.stringify(body)
        });
        if (!resp.ok) return this._apiError(resp, 'POST', path);
        return resp.json();
    }
    async _apiPut(path, body) {
        const resp = await fetch('/api/' + path, {
            method: 'PUT',
            headers: this._headers({ 'Content-Type': 'application/json' }),
            body: JSON.stringify(body)
        });
        if (!resp.ok) return this._apiError(resp, 'PUT', path);
        return resp.json();
    }
    async _apiDelete(path) {
        const resp = await fetch('/api/' + path, { method: 'DELETE', headers: this._headers() });
        if (!resp.ok) return this._apiError(resp, 'DELETE', path);
        return resp.json();
    }

    // 本地日期 YYYY-MM-DD（与服务器 date.today() 一致，按本地时区）
    _localToday() {
        const now = new Date();
        const pad = n => String(n).padStart(2, '0');
        return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    }

    // ==================== 公共 API ====================

    // ---------- 儿童 ----------
    async getKids() {
        if (this.isServer) {
            const data = await this._apiGet('kids');
            return data.kids || [];
        }
        const data = this._lsGet('kids') || { kids: [], lastId: 0 };
        return data.kids;
    }

    async getKid(id) {
        const kids = await this.getKids();
        return kids.find(k => k.id === id) || null;
    }

    async addKid(kid) {
        if (this.isServer) {
            const data = await this._apiPost('kids', { name: kid.name, avatar: kid.avatar || '👶' });
            return data.kid;
        }
        const data = this._lsGet('kids') || { kids: [], lastId: 0 };
        data.lastId = (data.lastId || 0) + 1;
        kid.id = 'kid_' + String(data.lastId).padStart(3, '0');
        kid.totalPoints = 0;
        kid.createdAt = new Date().toISOString().split('T')[0];
        data.kids.push(kid);
        this._lsSet('kids', data);
        return kid;
    }

    async updateKidAvatar(kidId, avatar) {
        if (this.isServer) {
            return this._apiPut('kids/' + kidId, { avatar });
        }
        const data = this._lsGet('kids');
        if (!data || !data.kids) throw new Error('no kids data');
        const kid = data.kids.find(k => k.id === kidId);
        if (!kid) throw new Error('kid not found');
        // 与后端一致的校验：非空；data:image 限长 300KB；emoji 短文本限 64 字符
        if (typeof avatar !== 'string' || !avatar.trim()) throw new Error('invalid avatar');
        if (avatar.startsWith('data:image/')) {
            if (avatar.length > 300000) throw new Error('avatar too large');
        } else if (avatar.length > 64) {
            throw new Error('avatar too long');
        }
        kid.avatar = avatar.trim();
        this._lsSet('kids', data);
        return kid;
    }

    async updateKidPoints(kidId, delta) {
        if (this.isServer) {
            // 服务器端通过 addTransaction 自动更新积分
            return null;
        }
        const data = this._lsGet('kids');
        if (!data || !data.kids) return null;
        const kid = data.kids.find(k => k.id === kidId);
        if (!kid) return null;
        const balance = (kid.totalPoints || 0) + delta;
        // 本地模式也做余额保护：兑换不允许透支成负数（与服务器一致）
        if (balance < 0) throw new Error('insufficient points');
        kid.totalPoints = balance;
        this._lsSet('kids', data);
        return kid;
    }

    async deleteKid(kidId) {
        if (this.isServer) {
            return this._apiDelete('kids/' + kidId);
        }
        const data = this._lsGet('kids');
        if (!data || !data.kids) return false;
        const idx = data.kids.findIndex(k => k.id === kidId);
        if (idx === -1) return false;
        data.kids.splice(idx, 1);
        this._lsSet('kids', data);
        // 级联清理该宝贝的流水，避免残留孤儿记录导致统计失真（与服务器模式行为一致）
        const txData = this._lsGet('transactions') || { transactions: [], lastId: 0 };
        const before = txData.transactions.length;
        txData.transactions = txData.transactions.filter(t => t.kidId !== kidId);
        if (txData.transactions.length !== before) this._lsSet('transactions', txData);
        return true;
    }

    // ---------- 交易记录 ----------
    async getTransactions() {
        if (this.isServer) {
            const data = await this._apiGet('transactions');
            return data.transactions || [];
        }
        const data = this._lsGet('transactions') || { transactions: [], lastId: 0 };
        return data.transactions;
    }

    async addTransaction(tx) {
        if (this.isServer) {
            const result = await this._apiPost('transactions', {
                kidId: tx.kidId, type: tx.type, points: tx.points, reason: tx.reason
            });
            return result;
        }
        // 本地模式：先校验余额并更新积分成功后再写入流水，避免失败时产生孤儿记录
        await this.updateKidPoints(tx.kidId, tx.points);

        const data = this._lsGet('transactions') || { transactions: [], lastId: 0 };
        data.lastId = (data.lastId || 0) + 1;
        tx.id = 'tx_' + String(data.lastId).padStart(3, '0');
        // 统一使用本地时间（无时区偏移），与服务器格式一致，避免历史页跨时区排序错乱
        const now = new Date();
        const pad = n => String(n).padStart(2, '0');
        tx.date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
        tx.timestamp = `${tx.date}T${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
        data.transactions.push(tx);
        this._lsSet('transactions', data);
        return tx;
    }

    async clearTransactionData() {
        if (this.isServer) {
            return this._apiDelete('transactions');
        }
        const kidsData = this._lsGet('kids') || { kids: [], lastId: 0 };
        kidsData.kids.forEach(k => k.totalPoints = 0);
        this._lsSet('kids', kidsData);
        this._lsSet('transactions', { transactions: [], lastId: 0 });
        return true;
    }

    // ---------- 预设奖励 ----------
    async getRewards() {
        if (this.isServer) {
            const data = await this._apiGet('rewards');
            return data.rewards || [];
        }
        const data = this._lsGet('rewards') || { rewards: [] };
        return data.rewards;
    }

    // ---------- 自定义任务（服务器模式走 API，本地模式走 localStorage）----------
    async getCustomTasks() {
        if (this.isServer) {
            const data = await this._apiGet('custom-tasks');
            return data.tasks || [];
        }
        const data = this._lsGet('custom_tasks') || { tasks: [] };
        return data.tasks;
    }

    async addCustomTask(task) {
        if (this.isServer) {
            const result = await this._apiPost('custom-tasks', task);
            task.id = result.id;
            return task;
        }
        const data = this._lsGet('custom_tasks') || { tasks: [] };
        data.tasks.push(task);
        this._lsSet('custom_tasks', data);
        return task;
    }

    async deleteCustomTask(taskId) {
        // taskId 可以是自增 id（服务器模式）或数组 index（本地模式）
        if (this.isServer) {
            return this._apiDelete('custom-tasks/' + taskId);
        }
        const data = this._lsGet('custom_tasks');
        if (!data) return;
        data.tasks.splice(taskId, 1);
        this._lsSet('custom_tasks', data);
    }

    // ---------- 自定义奖励（服务器模式走 API，本地模式走 localStorage）----------
    async getCustomRewards() {
        if (this.isServer) {
            const data = await this._apiGet('custom-rewards');
            return data.rewards || [];
        }
        const data = this._lsGet('custom_rewards') || { rewards: [] };
        return data.rewards;
    }

    async addCustomReward(reward) {
        if (this.isServer) {
            const result = await this._apiPost('custom-rewards', reward);
            reward.id = result.id;
            return reward;
        }
        const data = this._lsGet('custom_rewards') || { rewards: [] };
        const lastId = data.rewards.length
            ? parseInt(data.rewards.at(-1).id.split('_').pop()) : 0;
        reward.id = 'custom_' + String(lastId + 1).padStart(3, '0');
        data.rewards.push(reward);
        this._lsSet('custom_rewards', data);
        return reward;
    }

    async deleteCustomReward(id) {
        if (this.isServer) {
            return this._apiDelete('custom-rewards/' + id);
        }
        const data = this._lsGet('custom_rewards');
        if (!data) return;
        data.rewards = data.rewards.filter(r => r.id !== id);
        this._lsSet('custom_rewards', data);
    }

    // ---------- 自定义积分（预设任务/奖励的积分覆盖）----------
    async getCustomTaskPoints() {
        if (this.isServer) {
            try {
                const data = await this._apiGet('settings/custom_task_points');
                return data.value || {};
            } catch (e) {
                return {};
            }
        }
        try { return JSON.parse(localStorage.getItem(this._lsPrefix + 'custom_task_points')) || {}; }
        catch (e) { return {}; }
    }

    async saveCustomTaskPoints(data) {
        if (this.isServer) {
            return this._apiPut('settings/custom_task_points', { value: data });
        }
        localStorage.setItem(this._lsPrefix + 'custom_task_points', JSON.stringify(data));
    }

    async getCustomRewardPoints() {
        if (this.isServer) {
            try {
                const data = await this._apiGet('settings/custom_reward_points');
                return data.value || {};
            } catch (e) {
                return {};
            }
        }
        try { return JSON.parse(localStorage.getItem(this._lsPrefix + 'custom_reward_points')) || {}; }
        catch (e) { return {}; }
    }

    async saveCustomRewardPoints(data) {
        if (this.isServer) {
            return this._apiPut('settings/custom_reward_points', { value: data });
        }
        localStorage.setItem(this._lsPrefix + 'custom_reward_points', JSON.stringify(data));
    }

    // ---------- 宠物 ----------
    async getPets() {
        if (this.isServer) {
            const data = await this._apiGet('pets');
            return data.pets || [];
        }
        const data = this._lsGet('pets') || { pets: [], lastId: 0 };
        return data.pets;
    }

    async adoptPet({ kidId, name, avatar }) {
        if (this.isServer) {
            const data = await this._apiPost('pets', { kidId, name, avatar });
            return data.pet;
        }
        const data = this._lsGet('pets') || { pets: [], lastId: 0 };
        // 每个宝贝限领一只
        if (data.pets.some(p => p.kidId === kidId)) throw new Error('该宝贝已领养宠物');
        data.lastId = (data.lastId || 0) + 1;
        const pet = {
            id: 'pet_' + String(data.lastId).padStart(3, '0'),
            kidId, name, avatar: avatar || '🐣',
            feedCount: 0, waterCount: 0,
            lastWaterDate: '', lastPurrDate: '',
            createdAt: this._localToday()
        };
        data.pets.push(pet);
        this._lsSet('pets', data);
        return pet;
    }

    async feedPet(petId, food = 'meal') {
        const COST = 10; // 本地回退用；服务器模式按 food 档位定价
        if (this.isServer) {
            return this._apiPost('pets/' + petId + '/feed', { food });
        }
        const data = this._lsGet('pets') || { pets: [], lastId: 0 };
        const pet = data.pets.find(p => p.id === petId);
        if (!pet) throw new Error('pet not found');
        if (pet.lastFeedDate === this._localToday()) {
            throw new Error('今天已经喂过啦，每天限喂 1 次，明天再来~');
        }
        // 先扣积分（余额不足会 throw），成功后才增加喂养次数，避免产生孤儿扣费
        await this.updateKidPoints(pet.kidId, -COST);
        pet.feedCount = (pet.feedCount || 0) + 1;
        pet.lastFeedDate = this._localToday();
        this._lsSet('pets', data);
        // 记一笔流水，与服务器模式行为一致（喂养计入历史/统计）
        const now = new Date();
        const pad = n => String(n).padStart(2, '0');
        const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
        const txData = this._lsGet('transactions') || { transactions: [], lastId: 0 };
        txData.lastId = (txData.lastId || 0) + 1;
        txData.transactions.push({
            id: 'tx_' + String(txData.lastId).padStart(3, '0'),
            kidId: pet.kidId, type: 'redeem', points: -COST,
            reason: `喂养宠物：${pet.name}`, date,
            timestamp: `${date}T${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`
        });
        this._lsSet('transactions', txData);
        const kidData = this._lsGet('kids');
        const kid = kidData ? kidData.kids.find(k => k.id === pet.kidId) : null;
        return { status: 'ok', balance: kid ? kid.totalPoints : 0, feedCount: pet.feedCount, cost: COST };
    }

    // 喂水：免费，每日一次，计入成长（与喂养合计）
    async waterPet(petId) {
        if (this.isServer) {
            return this._apiPost('pets/' + petId + '/water', {});
        }
        const data = this._lsGet('pets') || { pets: [], lastId: 0 };
        const pet = data.pets.find(p => p.id === petId);
        if (!pet) throw new Error('pet not found');
        const today = this._localToday();
        if (pet.lastWaterDate === today) throw new Error('already watered today');
        pet.waterCount = (pet.waterCount || 0) + 1;
        pet.lastWaterDate = today;
        this._lsSet('pets', data);
        return { status: 'ok', waterCount: pet.waterCount,
                 careCount: (pet.feedCount || 0) + pet.waterCount };
    }

    // 抚摸：每日一次，奖励积分 + 写入流水
    async purrPet(petId) {
        const REWARD = 10; // 与 server.py PURR_REWARD 保持一致
        if (this.isServer) {
            return this._apiPost('pets/' + petId + '/purr', {});
        }
        const data = this._lsGet('pets') || { pets: [], lastId: 0 };
        const pet = data.pets.find(p => p.id === petId);
        if (!pet) throw new Error('pet not found');
        const today = this._localToday();
        if (pet.lastPurrDate === today) throw new Error('already petted today');
        // 先加积分（updateKidPoints 内部含校验），成功后再标记已抚摸
        await this.updateKidPoints(pet.kidId, REWARD);
        pet.lastPurrDate = today;
        this._lsSet('pets', data);
        // 记一笔流水（抚摸是赚积分，type=earn）
        const now = new Date();
        const pad = n => String(n).padStart(2, '0');
        const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
        const txData = this._lsGet('transactions') || { transactions: [], lastId: 0 };
        txData.lastId = (txData.lastId || 0) + 1;
        txData.transactions.push({
            id: 'tx_' + String(txData.lastId).padStart(3, '0'),
            kidId: pet.kidId, type: 'earn', points: REWARD,
            reason: `抚摸宠物：${pet.name}`, date,
            timestamp: `${date}T${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`
        });
        this._lsSet('transactions', txData);
        const kidData = this._lsGet('kids');
        const kid = kidData ? kidData.kids.find(k => k.id === pet.kidId) : null;
        return { status: 'ok', balance: kid ? kid.totalPoints : 0, reward: REWARD };
    }

    // 暂停模式（旅游/生病免衰减）：until='YYYY-MM-DD' 或 '' 取消
    async setPetPause(petId, until) {
        if (this.isServer) {
            return this._apiPost('pets/' + petId + '/pause', { until });
        }
        const data = this._lsGet('pets') || { pets: [] };
        const pet = data.pets.find(p => p.id === petId);
        if (pet) { pet.pausedUntil = until; this._lsSet('pets', data); }
        return { status: 'ok', pausedUntil: until };
    }

    // 成长日记：手动写一条里程碑
    async addPetDiary(petId, text) {
        if (this.isServer) {
            return this._apiPost('pets/' + petId + '/diary', { text });
        }
        const data = this._lsGet('pets') || { pets: [] };
        const pet = data.pets.find(p => p.id === petId);
        if (!pet) throw new Error('pet not found');
        pet.diary = pet.diary || [];
        pet.diary.push({ t: this._localToday(), type: 'note', text });
        this._lsSet('pets', data);
        return { status: 'ok', diary: pet.diary };
    }

    // 装扮商店：action='buy'|'equip', den=装扮id
    async petDen(petId, action, den) {
        if (this.isServer) {
            return this._apiPost('pets/' + petId + '/den', { action, den });
        }
        const data = this._lsGet('pets') || { pets: [] };
        const pet = data.pets.find(p => p.id === petId);
        if (!pet) throw new Error('pet not found');
        pet.denOwned = pet.denOwned || [];
        if (action === 'buy') {
            if (pet.denOwned.includes(den)) throw new Error('already owned');
            const price = (PET_DEN_CATALOG[den] || {}).price || 0;
            await this.updateKidPoints(pet.kidId, -price);
            pet.denOwned.push(den);
            pet.denCurrent = den;
        } else if (action === 'equip') {
            if (!pet.denOwned.includes(den)) throw new Error('not owned');
            pet.denCurrent = den;
        }
        this._lsSet('pets', data);
        return { status: 'ok', den, denOwned: pet.denOwned };
    }

    async deletePet(petId) {
        if (this.isServer) {
            return this._apiDelete('pets/' + petId);
        }
        const data = this._lsGet('pets');
        if (!data) return false;
        const before = data.pets.length;
        data.pets = data.pets.filter(p => p.id !== petId);
        if (data.pets.length === before) return false;
        this._lsSet('pets', data);
        return true;
    }

    // ---------- 统计 ----------
    async getStats() {
        if (this.isServer) {
            return this._apiGet('stats');
        }
        // 本地模式：前端计算
        const kids = await this.getKids();
        const txs = await this.getTransactions();

        const earned = txs.filter(t => t.type === 'earn').reduce((s, t) => s + t.points, 0);
        const redeemed = txs.filter(t => t.type === 'redeem').reduce((s, t) => s + Math.abs(t.points), 0);

        const kidStats = {};
        kids.forEach(k => { kidStats[k.id] = { name: k.name, earned: 0, redeemed: 0, balance: 0 }; });
        txs.forEach(t => {
            if (!kidStats[t.kidId]) return;
            if (t.type === 'earn') {
                kidStats[t.kidId].earned += t.points;
                kidStats[t.kidId].balance += t.points;
            } else {
                kidStats[t.kidId].redeemed += Math.abs(t.points);
                kidStats[t.kidId].balance += t.points;
            }
        });

        const last7 = [];
        for (let i = 6; i >= 0; i--) {
            const d = new Date(); d.setDate(d.getDate() - i);
            last7.push(d.toISOString().split('T')[0]);
        }
        const dailyData = last7.map(date => ({
            date,
            earn: txs.filter(t => t.date === date && t.type === 'earn').reduce((s, t) => s + t.points, 0),
            redeem: txs.filter(t => t.date === date && t.type === 'redeem').reduce((s, t) => s + Math.abs(t.points), 0)
        }));

        return {
            totalKids: kids.length,
            totalEarned: earned,
            totalRedeemed: redeemed,
            totalTransactions: txs.length,
            kidStats,
            dailyData
        };
    }

    // ---------- 预设任务（硬编码，不持久化）----------
    getDefaultTasks() {
        return [
            { icon: '📚', reason: '完成作业', points: 20 },
            { icon: '🧹', reason: '帮忙家务', points: 15 },
            { icon: '🏃', reason: '运动30分钟', points: 25 },
            { icon: '😊', reason: '表现良好', points: 10 },
            { icon: '🛏️', reason: '早起', points: 10 },
            { icon: '🌟', reason: '特殊表扬', points: 50 },
            { icon: '📖', reason: '阅读书籍', points: 15 },
            { icon: '🎨', reason: '画画', points: 10 },
            { icon: '🎵', reason: '练习乐器', points: 20 },
            { icon: '🧸', reason: '收拾玩具', points: 10 }
        ];
    }
}

// 全局单例
const dataManager = new DataManager();
