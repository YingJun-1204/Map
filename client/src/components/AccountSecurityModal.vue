<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { api } from '../api.js';

const props = defineProps({
  user: { type: Object, default: () => ({}) },
  emailEnabled: { type: Boolean, default: false },
});
const emit = defineEmits(['close', 'notify', 'busy', 'user-updated']);

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/* ---------------------------- 修改密码 ---------------------------- */
const currentPassword = ref('');
const newPassword = ref('');
const confirmPassword = ref('');
const pwdBusy = ref(false);
const pwdError = ref('');
const pwdOk = ref(false);

/* ---------------------------- 登录邮箱 ---------------------------- */
const loading = ref(props.emailEnabled);
const loadError = ref('');
const boundEmail = ref(props.user?.email || '');
const hasEmail = computed(() => Boolean(boundEmail.value));
const showEmailForm = ref(false);
const newEmail = ref('');
const emailCode = ref('');
const emailBusy = ref(false);
const emailCodeBusy = ref(false);
const emailCodeSent = ref(false);
const emailCodeMessage = ref('');
const emailCodeCooldown = ref(0);
const emailError = ref('');
let emailTimer = null;

const busy = computed(() => pwdBusy.value || emailBusy.value || emailCodeBusy.value);

function clearEmailCooldown() {
  clearInterval(emailTimer);
  emailTimer = null;
  emailCodeCooldown.value = 0;
}

function startEmailCooldown(seconds) {
  clearInterval(emailTimer);
  emailCodeCooldown.value = Math.max(1, Math.round(seconds));
  emailTimer = setInterval(() => {
    emailCodeCooldown.value -= 1;
    if (emailCodeCooldown.value <= 0) {
      emailCodeCooldown.value = 0;
      clearInterval(emailTimer);
      emailTimer = null;
    }
  }, 1000);
}

async function loadSecurity() {
  if (!props.emailEnabled) {
    loading.value = false;
    boundEmail.value = props.user?.email || '';
    showEmailForm.value = false;
    return;
  }
  loading.value = true;
  loadError.value = '';
  try {
    const res = await api.accountSecurity();
    boundEmail.value = res.email || props.user?.email || '';
    showEmailForm.value = false;
  } catch (e) {
    loadError.value = e.message || '读取账号安全信息失败';
    boundEmail.value = props.user?.email || '';
    showEmailForm.value = false;
  } finally {
    loading.value = false;
  }
}

async function submitPassword() {
  pwdError.value = '';
  pwdOk.value = false;
  if (!currentPassword.value) { pwdError.value = '请输入当前密码'; return; }
  if (newPassword.value.length < 6) { pwdError.value = '新密码至少需要 6 位'; return; }
  if (newPassword.value.length > 72) { pwdError.value = '新密码不能超过 72 位'; return; }
  if (newPassword.value === currentPassword.value) { pwdError.value = '新密码不能与当前密码相同'; return; }
  if (newPassword.value !== confirmPassword.value) { pwdError.value = '两次输入的新密码不一致'; return; }

  pwdBusy.value = true;
  emit('busy', true);
  try {
    await api.changePassword(currentPassword.value, newPassword.value);
    currentPassword.value = '';
    newPassword.value = '';
    confirmPassword.value = '';
    pwdOk.value = true;
    emit('notify', { text: '密码已修改，其他设备需重新登录', type: 'success' });
  } catch (e) {
    pwdError.value = e.message || '修改失败，请稍后再试';
  } finally {
    pwdBusy.value = false;
    emit('busy', false);
  }
}

function openEmailForm() {
  emailError.value = '';
  emailCodeMessage.value = '';
  emailCodeSent.value = false;
  newEmail.value = '';
  emailCode.value = '';
  clearEmailCooldown();
  showEmailForm.value = true;
}

function cancelEmailForm() {
  if (busy.value) return;
  showEmailForm.value = false;
  emailError.value = '';
  emailCodeMessage.value = '';
  emailCodeSent.value = false;
  newEmail.value = '';
  emailCode.value = '';
  clearEmailCooldown();
}

function validateEmailForm(requireCode) {
  const addr = newEmail.value.trim();
  if (!addr) { emailError.value = '请输入邮箱地址'; return ''; }
  if (!EMAIL_RE.test(addr)) { emailError.value = '请输入正确的邮箱地址'; return ''; }
  if (addr.toLowerCase() === boundEmail.value.toLowerCase()) {
    emailError.value = '新邮箱与当前登录邮箱相同';
    return '';
  }
  if (requireCode) {
    const c = emailCode.value.trim();
    if (!/^\d{6}$/.test(c)) { emailError.value = '请输入 6 位邮箱验证码'; return ''; }
  }
  return addr;
}

async function sendEmailCode() {
  emailError.value = '';
  if (busy.value || emailCodeCooldown.value > 0) return;
  const addr = validateEmailForm(false);
  if (!addr) return;
  emailCodeBusy.value = true;
  emit('busy', true);
  try {
    await api.bindEmailCode(addr);
    emailCodeSent.value = true;
    emailCodeMessage.value = `验证码已发送至 ${addr}，10 分钟内有效，请查收邮箱（也看看垃圾箱）。`;
    startEmailCooldown(60);
  } catch (e) {
    emailError.value = e.message || '验证码发送失败，请稍后再试';
    if (e.status === 429) {
      const sec = Number((/(\d+)\s*秒/.exec(e.message || '') || [])[1]);
      startEmailCooldown(sec > 0 ? sec : 60);
    }
  } finally {
    emailCodeBusy.value = false;
    emit('busy', false);
  }
}

async function submitEmail() {
  emailError.value = '';
  const addr = validateEmailForm(true);
  if (!addr) return;
  emailBusy.value = true;
  emit('busy', true);
  try {
    const res = await api.bindEmail(addr, emailCode.value.trim());
    boundEmail.value = res.user?.email || addr;
    emit('user-updated', res.user);
    showEmailForm.value = false;
    newEmail.value = '';
    emailCode.value = '';
    emailCodeMessage.value = '';
    emailCodeSent.value = false;
    clearEmailCooldown();
    emit('notify', {
      text: '登录邮箱已更换，下次可使用新邮箱登录',
      type: 'success',
    });
  } catch (e) {
    emailError.value = e.message || '保存邮箱失败，请稍后再试';
  } finally {
    emailBusy.value = false;
    emit('busy', false);
  }
}

onMounted(loadSecurity);
onBeforeUnmount(() => clearEmailCooldown());
</script>

<template>
  <div class="modal-mask" @mousedown.self="!busy && emit('close')">
    <div class="modal-card account-security-card" role="dialog" aria-modal="true" aria-labelledby="account-security-title">
      <header class="modal-head">
        <div>
          <span class="modal-kicker">ACCOUNT SECURITY</span>
          <h2 id="account-security-title" class="serif">账号与安全</h2>
        </div>
        <button type="button" class="icon-btn" title="关闭" :disabled="busy" @click="emit('close')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18" /></svg>
        </button>
      </header>

      <div class="modal-body as-body">
        <section class="as-section">
          <h3 class="as-section-title">修改密码</h3>
          <p class="as-desc">修改成功后，当前设备保持登录，其他设备上的旧登录会自动失效。</p>
          <form class="as-form" autocomplete="off" @submit.prevent="submitPassword">
            <label class="field">
              <span class="field-label">当前密码</span>
              <input v-model="currentPassword" type="password" maxlength="72" autocomplete="current-password" placeholder="请输入当前密码" />
            </label>
            <div class="field-row">
              <label class="field">
                <span class="field-label">新密码</span>
                <input v-model="newPassword" type="password" maxlength="72" autocomplete="new-password" placeholder="至少 6 位" />
              </label>
              <label class="field">
                <span class="field-label">确认新密码</span>
                <input v-model="confirmPassword" type="password" maxlength="72" autocomplete="new-password" placeholder="再输入一次新密码" />
              </label>
            </div>
            <div v-if="pwdError" class="form-error">{{ pwdError }}</div>
            <div v-if="pwdOk" class="form-ok" role="status">密码已修改，其他设备需重新登录。</div>
            <div class="as-actions">
              <button type="submit" class="btn primary as-save-pwd" :disabled="busy">
                {{ pwdBusy ? '保存中…' : '保存新密码' }}
              </button>
            </div>
          </form>
        </section>

        <hr class="as-divider" />

        <!-- 网页版：更换登录邮箱 -->
        <section v-if="emailEnabled" class="as-section">
          <h3 class="as-section-title">登录邮箱</h3>
          <p class="as-desc">当前登录邮箱用于登录和找回密码；更换邮箱需要验证新邮箱。</p>

          <div v-if="loading" class="as-status muted">正在读取邮箱状态…</div>
          <div v-else-if="loadError" class="form-error as-load-error">
            {{ loadError }}
            <button type="button" class="link-btn" @click="loadSecurity">重试</button>
          </div>
          <template v-else>
            <div class="as-status" :class="hasEmail ? 'ok' : 'warn'">
              <i class="as-dot" aria-hidden="true"></i>
              <span v-if="hasEmail">当前登录邮箱：<strong>{{ boundEmail }}</strong></span>
              <span v-else>当前账号未设置登录邮箱，请退出后重新登录或联系管理员</span>
            </div>

            <form v-if="showEmailForm" class="as-form as-email-form" autocomplete="off" @submit.prevent="submitEmail">
              <label class="field">
                <span class="field-label">新邮箱</span>
                <input v-model="newEmail" type="email" maxlength="254" autocomplete="email" placeholder="you@example.com" />
              </label>
              <label class="field">
                <span class="field-label">邮箱验证码</span>
                <div class="code-row">
                  <input
                    v-model="emailCode"
                    type="text"
                    inputmode="numeric"
                    maxlength="6"
                    autocomplete="one-time-code"
                    placeholder="6 位数字"
                  />
                  <button
                    type="button"
                    class="btn ghost code-btn"
                    :disabled="busy || emailCodeCooldown > 0"
                    @click="sendEmailCode"
                  >
                    {{ emailCodeCooldown > 0 ? `${emailCodeCooldown}s 后重发` : emailCodeBusy ? '发送中…' : emailCodeSent ? '重新发送' : '获取验证码' }}
                  </button>
                </div>
              </label>
              <p v-if="emailCodeMessage" class="auth-hint auth-code-hint" role="status">{{ emailCodeMessage }}</p>
              <div v-if="emailError" class="form-error">{{ emailError }}</div>
              <div class="as-actions">
                <button type="button" class="btn ghost" :disabled="busy" @click="cancelEmailForm">取消</button>
                <button type="submit" class="btn primary as-save-email" :disabled="busy">
                  {{ emailBusy ? '保存中…' : '确认更换' }}
                </button>
              </div>
            </form>

            <div v-else-if="hasEmail" class="as-actions">
              <button type="button" class="btn ghost as-email-toggle" :disabled="busy" @click="openEmailForm">
                更换邮箱
              </button>
            </div>
          </template>
        </section>

        <!-- 桌面本地版：账号仅存本机，不需要邮箱 -->
        <section v-else class="as-section">
          <h3 class="as-section-title">本地账号</h3>
          <p class="as-desc">本地版的数据和账号只保存在这台电脑上，不会上传到服务器，也不需要邮箱。</p>
          <div class="as-status ok">
            <i class="as-dot" aria-hidden="true"></i>
            <span>当前本地账号：<strong>{{ user.username || '—' }}</strong></span>
          </div>
          <p class="as-desc as-local-note">
            忘记密码时，请在登录页点击「忘记密码？」，直接在本机重置密码；本地账号与网页版账号相互独立。
          </p>
        </section>
      </div>

      <footer class="modal-foot">
        <button type="button" class="btn ghost as-done-btn" :disabled="busy" @click="emit('close')">完成</button>
      </footer>
    </div>
  </div>
</template>