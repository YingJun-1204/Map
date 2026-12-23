<script setup>
// 本地版提醒：未填写自己的高德 Key 时，使用内置默认 Key（每日额度有限）
defineEmits(['close', 'open-settings']);
</script>

<template>
  <div class="modal-mask" @mousedown.self="$emit('close')">
    <div class="modal-card key-notice-card" role="alertdialog" aria-modal="true" aria-labelledby="key-notice-title">
      <header class="modal-head">
        <div>
          <span class="modal-kicker">AMAP KEY NOTICE</span>
          <h2 id="key-notice-title" class="serif">正在使用默认高德 Key</h2>
        </div>
        <button type="button" class="icon-btn" title="关闭" @click="$emit('close')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18" /></svg>
        </button>
      </header>

      <div class="modal-body">
        <div class="key-warn-box">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
            <path d="M12 3.5 2.8 19.5h18.4L12 3.5Z" /><path d="M12 10v4.2" /><circle cx="12" cy="17" r="0.6" fill="currentColor" />
          </svg>
          <p>你还没有填写自己的高德 Key，当前使用的是漫迹内置的<strong>默认 Key</strong>。高德每日调用额度有限，当使用人数较多时，地点搜索、点地图后的地址解析可能出现<b>额度不足</b>或失败的情况。</p>
        </div>

        <p class="key-tip">建议免费申请一个自己的高德「Web 服务」Key，只需一分钟，填好后只保存在本机：</p>
        <ol class="key-steps">
          <li>打开高德开放平台 <b>lbs.amap.com</b>，注册并完成个人开发者认证</li>
          <li>控制台 → 应用管理 → 创建应用 → 添加 Key，服务平台选「Web服务」</li>
          <li>复制生成的那串 32 位 Key，回到这里点击「去填写自己的 Key」粘贴保存</li>
        </ol>
      </div>

      <footer class="modal-foot">
        <button type="button" class="btn ghost" @click="$emit('close')">暂不设置，继续使用</button>
        <button type="button" class="btn primary" @click="$emit('open-settings')">去填写自己的 Key</button>
      </footer>
    </div>
  </div>
</template>