'use strict';

// 实验申请页:靠链接里的一次性申请码授权(与配对页同一模型)。
// 打开页面、拉取目录不消耗申请码;只有设备确认「提交成功」才让它作废。
(function () {
  const LIMITS = {
    applicant: 40,
    contact: 60,
    when: 20,
    className: 40,
    extraLine: 80,
    extraLines: 10,
    notes: 300,
    experiments: 50,
  };
  let submitted = false;

  const b64u = (s) => s.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '=');
  const bytes = (s) => Uint8Array.from(atob(b64u(s)), (c) => c.charCodeAt(0));
  const field = (id) => document.getElementById(id);
  const show = (text, kind) => {
    const status = field('status');
    status.textContent = text;
    status.className = kind || '';
  };

  // 申请码只留在内存里:读完立刻从地址栏抹掉,不随截图、历史记录外泄。
  function ticket() {
    const raw = location.hash.slice(1);
    history.replaceState(null, '', location.pathname);
    if (!raw) {
      show('请扫描管理员出示的申请二维码。', 'error');
      return null;
    }
    try {
      const payload = JSON.parse(new TextDecoder().decode(bytes(raw)));
      if (
        payload.v !== 1 ||
        typeof payload.relay !== 'string' ||
        typeof payload.deviceId !== 'string' ||
        typeof payload.code !== 'string' ||
        !Number.isSafeInteger(payload.exp)
      ) {
        throw new Error('bad payload');
      }
      if (location.origin !== payload.relay) throw new Error('wrong relay');
      return payload;
    } catch {
      show('申请链接不完整，请让管理员重新生成。', 'error');
      return null;
    }
  }

  async function post(path, body) {
    try {
      const response = await fetch(path, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      let data = {};
      try {
        data = await response.json();
      } catch {
        // 非 JSON 响应(限流等)按状态码给提示
      }
      return { status: response.status, data };
    } catch {
      return { status: 0, data: {} };
    }
  }

  function describe(status) {
    if (status === 410) return '申请链接已使用或已过期，请让管理员重新生成。';
    if (status === 503) return '实验室管理电脑暂时离线，请稍后重试（链接仍有效）。';
    if (status === 409) return '这个链接正在提交中，请稍候。';
    if (status === 429) return '操作太频繁，请一分钟后再试。';
    if (status === 400) return '申请内容不符合要求，请检查后重试。';
    return '连接失败，请稍后重试。';
  }

  // 实验名称来自台账,一律用 textContent 渲染,不拼 HTML。
  function renderCatalog(experiments) {
    const list = field('experiments');
    list.textContent = '';
    field('catalogState').textContent = experiments.length
      ? ''
      : '实验目录还是空的，请在下面填写要做的实验。';
    for (const experiment of experiments) {
      const label = document.createElement('label');
      label.className = 'choice';
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.value = String(experiment.id);
      const text = document.createElement('span');
      text.textContent = typeof experiment.name === 'string' ? experiment.name : String(experiment.id);
      label.append(box, text);
      if (experiment.tag) {
        const tag = document.createElement('span');
        tag.className = 'tag';
        tag.textContent = String(experiment.tag);
        label.append(tag);
      }
      list.append(label);
    }
    field('submit').disabled = false;
  }

  function collect(payload) {
    const value = (id) => field(id).value.trim();
    const applicantName = value('applicant').slice(0, LIMITS.applicant);
    const extraExperiments = value('extra')
      .split(/\r?\n/)
      .map((line) => line.trim().slice(0, LIMITS.extraLine))
      .filter(Boolean)
      .slice(0, LIMITS.extraLines);
    const experimentIds = [...field('experiments').querySelectorAll('input:checked')]
      .map((box) => box.value)
      .slice(0, LIMITS.experiments);
    if (!applicantName) throw new Error('请填写申请人姓名。');
    if (!experimentIds.length && !extraExperiments.length) {
      throw new Error('请至少勾选一个要做的实验，或在「其他要做的实验」里填写。');
    }
    return {
      deviceId: payload.deviceId,
      code: payload.code,
      application: {
        applicantName,
        contact: value('contact').slice(0, LIMITS.contact),
        useTime: value('when').slice(0, LIMITS.when),
        className: value('className').slice(0, LIMITS.className),
        experimentIds,
        extraExperiments,
        notes: value('notes').slice(0, LIMITS.notes),
      },
    };
  }

  async function init() {
    const payload = ticket();
    if (!payload) return;
    const left = payload.exp - Math.floor(Date.now() / 1000);
    field('ttl').textContent = String(Math.max(1, Math.ceil(left / 60)));
    if (left <= 0) {
      show('申请链接已过期，请让管理员重新生成。', 'error');
      return;
    }
    const response = await post('/apply/catalog', { deviceId: payload.deviceId, code: payload.code });
    if (response.status !== 200) {
      show(describe(response.status), 'error');
      return;
    }
    const experiments = response.data.experiments;
    renderCatalog(Array.isArray(experiments) ? experiments : []);
    field('form').hidden = false;
    field('applicant').focus();
    field('form').addEventListener('submit', async (event) => {
      event.preventDefault();
      if (submitted) return;
      let body;
      try {
        body = collect(payload);
      } catch (error) {
        show(error instanceof Error ? error.message : '申请内容不符合要求。', 'error');
        return;
      }
      field('submit').disabled = true;
      show('正在提交…');
      const result = await post('/apply/submit', body);
      if (result.status === 200) {
        submitted = true;
        field('form').hidden = true;
        show('已提交，等待实验室管理员审批。', 'ok');
        return;
      }
      show(describe(result.status), 'error');
      field('submit').disabled = false;
    });
  }

  if (typeof document !== 'undefined') void init();
})();
