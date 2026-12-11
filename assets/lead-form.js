/*!
 * lead-form.js — 优家美 aiqiangban.com 在线询盘表单
 * 原生 JS，无任何第三方库 / 无外部 CDN。
 *
 * 契约：
 *   - document 级 submit 监听，命中 [data-lead-form] 的表单时 preventDefault()
 *   - 仅 homepage_quote / ask_quote 走 FormSubmit AJAX（GitHub Pages 上没有 /api/lead）
 *   - 校验：姓名非空；电话去空格/连字符后必须匹配 /^1[3-9]\d{9}$/
 *   - 提交：POST https://formsubmit.co/ajax/xiaoyi55@126.com
 *     Content-Type 与 Accept 均为 application/json，无 token / 密钥
 *   - 成功：FormSubmit 把 success 做成字符串。HTTP 200 且
 *     String(success).trim()==="true" 才算送达。
 *     {"success":"false"} 也是 HTTP 200，不能用真值判断，也不能只看 {ok:true}
 *   - 降级（抛错 / 非 2xx / 响应非 JSON / success 不是 "true" / 超时）：
 *     展示交付面板（复制询盘内容 + 拨号链接 + 微信提示 + **邮件直达**）
 *
 * 2026-12-07 实测补一条：formsubmit.co 整个源站挂了（HTTP 521 / Cloudflare
 * "error code: 521"，连 https://formsubmit.co/ 根路径也是 521，同期其它站点
 * 全部 200 ⇒ 是它自己的服务端故障，不是本机网络）。
 * ⇒ 那时全站 1402 个在线询盘入口**全部**投递失败，只剩「复制内容→微信」
 * 这条纯手工路径（客户要自己切 App、手动粘贴）⇒ 线索大量流失。
 * ⇒ 降级面板里必须有一条**不依赖任何第三方服务**的交付通道：
 *   mailto: 用客户自己的邮件客户端直发到 xiaoyi55@126.com，主题和正文
 *   都已带好 ⇒ 一次点击即交付，不需要客户做任何复制粘贴动作。
 */
(function () {
  "use strict";

  var FORMSUBMIT_ENDPOINT = "https://formsubmit.co/ajax/xiaoyi55@126.com";
  // 2026-12-09 实测：formsubmit.co 源站部分恢复（根路径 200/5.9s），但 AJAX 端点
  // 挂 39~50 秒后返回 HTTP 500（表单提交 3 次全部 HTTP 000 超时）⇒ 端点实际不可用。
  // 原 15000ms 让访客在「提交中…」上干等 15 秒才看到降级面板（邮件/电话/微信），
  // 这 15 秒是纯流失窗口：手机上等不到就关页面了。
  // ⇒ 降到 6000ms：后端正常时远够用（实测健康响应 <2s），后端挂时把降级面板
  //   提前 9 秒推给访客。降级面板本身就是可用交付通道，不是「失败页」。
  var TIMEOUT_MS = 6000;
  // 端点熔断：formsubmit.co 的 AJAX 端点已连续多日不可用（2026-12-10/12-11 日报实测
  // HTTP 0 超时；2026-12-11 23:39 复测 40 秒后返回 Cloudflare "error code: 521"）。
  // 端点挂着时，每个访客都要先在「提交中…」上干等 TIMEOUT_MS 才看到降级面板 ——
  // 那几秒是纯流失窗口（手机上等不到就关页面了）。
  // ⇒ 记住上一次失败，TTL 内把等待窗口压到 SHORT_TIMEOUT_MS；
  //   端点一旦成功立刻清掉记忆，恢复正常等待。TTL 取 30 分钟：够短，
  //   端点恢复后不需要人工干预就能自动回到正常路径。
  var SHORT_TIMEOUT_MS = 1500;
  var FAIL_TTL_MS = 30 * 60 * 1000;
  var FAIL_KEY = "aiqiangban_lead_ep_fail_ts";
  var PHONE_RE = /^1[3-9]\d{9}$/;
  var WEIXIN_PHONE = "13073398902";
  // 询盘收件邮箱（与 formsubmit.co 的接收地址同一个）⇒ 降级时邮件直达也落到同一信箱
  var MAILBOX = "xiaoyi55@126.com";
  var SUCCESS_TEXT = "已收到您的需求，报价单会发到微信 " + WEIXIN_PHONE;
  var SUBJECT_BY_FORM = {
    homepage_quote: "【官网首页询盘】aiqiangban.com",
    ask_quote: "【在线询价页询盘】aiqiangban.com"
  };

  function formIdOf(form) {
    return (form && form.getAttribute && form.getAttribute("data-lead-form")) || "";
  }

  function usesFormSubmit(form) {
    return Object.prototype.hasOwnProperty.call(SUBJECT_BY_FORM, formIdOf(form));
  }

  function oneLine(value) {
    return String(value || "").replace(/[\r\n]+/g, " ").trim();
  }

  function emailSubject(formId, topic) {
    var base = SUBJECT_BY_FORM[formId] || "【网站询盘】aiqiangban.com";
    var extra = oneLine(topic);
    var subject = extra ? base + "｜" + extra : base;
    return subject.length > 140 ? subject.slice(0, 140) : subject;
  }

  // FormSubmit AJAX 成功体是 {"success":"true","message":"..."}（success 为字符串）。
  // 失败经常同样是 HTTP 200 + {"success":"false"}，而 "false" 在 JS 里是真值。
  function isFormSubmitSuccess(json) {
    if (!json || typeof json !== "object") return false;
    return String(json.success).trim() === "true";
  }

  function getParam(name) {
    try {
      return new URLSearchParams(window.location.search).get(name) || "";
    } catch (e) {
      return "";
    }
  }

  function fieldValue(form, name) {
    var el = form.querySelector('[name="' + name + '"]');
    if (!el) return "";
    var v = el.value;
    return typeof v === "string" ? v.trim() : "";
  }

  function rawFieldValue(form, name) {
    var el = form.querySelector('[name="' + name + '"]');
    if (!el || typeof el.value !== "string") return "";
    return el.value;
  }

  function normalizePhone(raw) {
    return String(raw || "").replace(/[\s\-　]/g, "");
  }

  function setText(node, text) {
    if (!node) return;
    while (node.firstChild) node.removeChild(node.firstChild);
    node.appendChild(document.createTextNode(text));
  }

  function ensureBox(form, className, tag) {
    var box = form.querySelector("." + className);
    if (!box) {
      box = document.createElement(tag || "div");
      box.className = className;
      form.appendChild(box);
    }
    return box;
  }

  function showError(form, message, field) {
    var box = ensureBox(form, "aiq-lead-error", "p");
    box.setAttribute("role", "alert");
    setText(box, message);
    box.style.color = "#c0392b";
    box.style.fontWeight = "700";
    box.style.margin = "8px 0 0";
    if (field && typeof field.focus === "function") {
      try { field.focus(); } catch (e) {}
    }
  }

  function clearError(form) {
    var box = form.querySelector(".aiq-lead-error");
    if (box && box.parentNode) box.parentNode.removeChild(box);
  }

  function showOk(form, code) {
    var box = ensureBox(form, "aiq-lead-ok", "div");
    box.setAttribute("role", "status");
    setText(box, SUCCESS_TEXT + (code ? "（单号 " + code + "）" : ""));
    box.style.cssText =
      "background:#eaf7ea;border:1px solid #b6dfb6;border-radius:8px;padding:14px 16px;margin:14px 0;color:#1e6b1e;font-weight:700";
  }

  function filled(value, hint) {
    var v = String(value == null ? "" : value).trim();
    return v ? v : hint;
  }

  function buildInquiryText(data) {
    // 销售看的是微信消息，不是 URL 串 ⇒ 优先显示「咨询主题」+ 解码后的来源落地页
    var topic = data.topic || "（未指定）";
    var origin = data.origin_page || data.source_page;
    // 空字段写成「（未填）」而不是留空 ⇒ 客户一眼知道哪些信息要补，
    // 不会把一张半空的表当成「已经报过了」发出去。
    return (
      "【网站询盘】\n" +
      "咨询主题：" + topic + "\n" +
      "姓名：" + filled(data.name, "（未填）") + "\n" +
      "电话：" + filled(data.phone, "（未填）") + "\n" +
      "项目城市：" + filled(data.city, "（未填）") + "\n" +
      "面积/工程量：" + filled(data.area, "（未填）") + "\n" +
      "需求：" + filled(data.message, "（未填）") + "\n" +
      "来源页：" + origin
    );
  }

  // 邮件直达链接：不依赖任何第三方服务，客户点一下就在自己的邮件客户端里
  // 打开一封写好的询盘（主题带来源页，正文带全部字段）⇒ 一次点击即交付。
  // 主题里的换行/中文要编码，否则部分邮件客户端会把参数截断。
  // formId 传进来 ⇒ 主题与在线提交那条路径完全一致（大哥能分清首页/询价页来源）。
  function buildMailtoHref(formId, data) {
    var subject = emailSubject(formId, data.topic || "");
    var body = buildInquiryText(data);
    return (
      "mailto:" + MAILBOX +
      "?subject=" + encodeURIComponent(subject) +
      "&body=" + encodeURIComponent(body)
    );
  }

  // 短信直达：与邮件同一个思路，但走客户手机自带的短信应用 ——
  // 邮件客户端在手机上常常没登录/没配置（尤其是安卓），短信是**每台手机都能发**的。
  // 2026-12-11 实测：全站 0 个 sms: 通道，而 AJAX 端点已连续多日不可用
  // ⇒ 降级面板里必须有一条不依赖任何第三方服务、也不依赖邮件客户端的通道。
  // sms: 的 body 参数各家客户端支持不一（iOS 用 ?body=，部分安卓用 ?body= 也认），
  // 用 ?body= 是兼容性最广的写法。
  function buildSmsHref(data) {
    var body = buildInquiryText(data);
    return "sms:" + WEIXIN_PHONE + "?body=" + encodeURIComponent(body);
  }

  // 端点熔断记忆：读/写 localStorage，全程 try/catch（隐私模式下 localStorage 会抛）。
  function endpointRecentlyFailed() {
    try {
      var ts = parseInt(window.localStorage.getItem(FAIL_KEY) || "0", 10);
      if (!ts) return false;
      return (new Date().getTime() - ts) < FAIL_TTL_MS;
    } catch (e) {
      return false;
    }
  }

  function markEndpointFailed() {
    try {
      window.localStorage.setItem(FAIL_KEY, String(new Date().getTime()));
    } catch (e) {}
  }

  function clearEndpointFailed() {
    try {
      window.localStorage.removeItem(FAIL_KEY);
    } catch (e) {}
  }

  // 表单里已填内容 → 交付数据（与在线提交那条路径共用同一份结构）
  function collectFormData(form) {
    return {
      name: fieldValue(form, "name"),
      phone: normalizePhone(fieldValue(form, "phone")),
      city: fieldValue(form, "city"),
      area: fieldValue(form, "area"),
      message: fieldValue(form, "message"),
      source_page: window.location.pathname + window.location.search,
      topic: getParam("from") || "",
      origin_page: getParam("url") || ""
    };
  }

  // 「常驻交付通道」：页面上一眼能看到的邮件直达入口。
  // 为什么要常驻（而不是只在提交失败后才显示）：
  //   2026-12-07 实测 formsubmit.co 整站 521 ⇒ 每个访客提交后都要等失败，
  //   等到了才看到降级面板 ⇒ 一部分人等不到就走了，询盘直接丢。
  //   通道常驻 ⇒ 不依赖任何第三方服务是否在线，也不依赖客户愿不愿意等。
  // 客户填了表单后，这个链接会自动带上已填内容 ⇒ 一次点击即交付，不用手打。
  function wireDirectMailLinks() {
    var links = document.querySelectorAll("[data-lead-direct-mail]");
    if (!links.length) return;

    function update(link) {
      var formId = link.getAttribute("data-lead-direct-mail");
      var form = document.querySelector('[data-lead-form="' + formId + '"]');
      if (!form) return;
      link.href = buildMailtoHref(formId, collectFormData(form));
    }

    var forms = document.querySelectorAll("[data-lead-form]");
    for (var i = 0; i < forms.length; i++) {
      (function (form) {
        var fields = form.querySelectorAll("input[name], textarea[name], select[name]");
        for (var j = 0; j < fields.length; j++) {
          var evt = fields[j].tagName === "SELECT" ? "change" : "input";
          fields[j].addEventListener(evt, function () {
            for (var k = 0; k < links.length; k++) {
              if (links[k].getAttribute("data-lead-direct-mail") === formIdOf(form)) {
                update(links[k]);
              }
            }
          });
        }
      })(forms[i]);
    }

    for (var k = 0; k < links.length; k++) {
      update(links[k]);
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", wireDirectMailLinks);
  } else {
    wireDirectMailLinks();
  }

  function copyText(textarea, statusNode) {
    function fallbackSelect() {
      try {
        textarea.focus();
        textarea.select();
        if (textarea.setSelectionRange) {
          textarea.setSelectionRange(0, (textarea.value || "").length);
        }
        if (statusNode) setText(statusNode, "已为您选中询盘内容，请手动复制（长按或 Ctrl/⌘+C）。");
      } catch (e) {
        if (statusNode) setText(statusNode, "复制失败，请手动长按选中上方内容复制。");
      }
    }

    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      navigator.clipboard.writeText(textarea.value)
        .then(function () {
          if (statusNode) setText(statusNode, "询盘内容已复制，可直接粘贴到微信发给 13073398902。");
        })
        .catch(function () {
          var ok = false;
          try {
            ok = document.execCommand("copy");
          } catch (e) {
            ok = false;
          }
          if (ok) {
            if (statusNode) setText(statusNode, "询盘内容已复制，可直接粘贴到微信发给 13073398902。");
          } else {
            fallbackSelect();
          }
        });
      return;
    }

    var ok = false;
    try {
      textarea.focus();
      textarea.select();
      ok = document.execCommand("copy");
    } catch (e) {
      ok = false;
    }
    if (ok) {
      if (statusNode) setText(statusNode, "询盘内容已复制，可直接粘贴到微信发给 13073398902。");
    } else {
      fallbackSelect();
    }
  }

  function showFallback(form, data, reason) {
    var box = ensureBox(form, "aiq-lead-fallback", "div");
    box.setAttribute("role", "alert");
    box.style.cssText =
      "background:#fff8ec;border:1px solid #f0d3a0;border-radius:8px;padding:16px 18px;margin:14px 0";

    while (box.firstChild) box.removeChild(box.firstChild);

    var title = document.createElement("h3");
    title.style.cssText = "margin:0 0 8px;color:#b26a00";
    setText(title, "在线提交没成功，请用下面的方式把需求发给我们（内容已经帮你写好）");
    box.appendChild(title);

    if (reason) {
      var reasonEl = document.createElement("p");
      reasonEl.style.cssText = "margin:0 0 8px;color:#a05a00;font-size:.92rem";
      setText(reasonEl, reason);
      box.appendChild(reasonEl);
    }

    var textarea = document.createElement("textarea");
    textarea.className = "aiq-lead-text";
    textarea.setAttribute("readonly", "readonly");
    textarea.setAttribute("aria-label", "询盘内容");
    textarea.style.cssText =
      "width:100%;min-height:150px;margin:10px 0;padding:10px;border:1px solid #e2cfa8;border-radius:6px;font:inherit;font-size:.92rem;line-height:1.6;box-sizing:border-box;background:#fff";
    textarea.value = buildInquiryText(data);
    box.appendChild(textarea);

    var status = document.createElement("p");
    status.className = "aiq-lead-copy-status";
    status.style.cssText = "margin:0 0 10px;color:#666;font-size:.9rem;min-height:1.4em";
    setText(status, "");
    box.appendChild(status);

    var copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "aiq-lead-copy";
    setText(copyBtn, "复制询盘内容");
    copyBtn.style.cssText =
      "border:1px solid #007acc;background:#007acc;color:#fff;border-radius:6px;padding:10px 16px;font:inherit;font-weight:700;cursor:pointer;margin:0 8px 8px 0";
    copyBtn.addEventListener("click", function () {
      copyText(textarea, status);
    });
    box.appendChild(copyBtn);

    // 邮件直达：点一下就在客户自己的邮件客户端里打开一封写好的询盘。
    // 放在「复制」前面 —— 复制还要客户自己切 App 粘贴，邮件是一次点击就交付。
    var mailLink = document.createElement("a");
    mailLink.className = "aiq-lead-mailto";
    mailLink.href = buildMailtoHref(formIdOf(form), data);
    mailLink.setAttribute("data-lead-action", "email");
    mailLink.style.cssText =
      "display:inline-block;background:#1a7f37;color:#fff;border-radius:6px;padding:10px 16px;font:inherit;font-weight:700;text-decoration:none;margin:0 8px 8px 0";
    setText(mailLink, "一键发邮件给我们");
    box.appendChild(mailLink);

    // 短信直达：手机上邮件客户端常常没配置，短信是每台手机都能发的通道。
    // 与邮件并列，不替代它 —— 客户用哪个顺手就用哪个。
    var smsLink = document.createElement("a");
    smsLink.className = "aiq-lead-sms";
    smsLink.href = buildSmsHref(data);
    smsLink.setAttribute("data-lead-action", "sms");
    smsLink.style.cssText =
      "display:inline-block;background:#0b6bcb;color:#fff;border-radius:6px;padding:10px 16px;font:inherit;font-weight:700;text-decoration:none;margin:0 8px 8px 0";
    setText(smsLink, "一键发短信给我们");
    box.appendChild(smsLink);

    var telLink = document.createElement("a");
    telLink.className = "aiq-lead-tel";
    telLink.href = "tel:13073398902";
    telLink.setAttribute("data-lead-action", "phone");
    telLink.style.cssText = "font-weight:700;margin:0 8px 8px 0;display:inline-block";
    setText(telLink, "直接拨号 " + WEIXIN_PHONE);
    box.appendChild(telLink);

    var wechat = document.createElement("p");
    wechat.className = "aiq-lead-wechat";
    wechat.style.cssText = "margin:6px 0 10px;font-size:.95rem";
    setText(wechat, "或直接微信联系 13073398902，粘贴以上内容");
    box.appendChild(wechat);

    var retry = document.createElement("button");
    retry.type = "button";
    retry.className = "aiq-lead-retry";
    setText(retry, "发送失败，试试其他方式");
    retry.style.cssText =
      "border:1px solid #b26a00;background:#fff;color:#b26a00;border-radius:6px;padding:10px 16px;font:inherit;font-weight:700;cursor:pointer";
    retry.addEventListener("click", function () {
      box.scrollIntoView && box.scrollIntoView({ behavior: "smooth", block: "center" });
      try { textarea.focus(); textarea.select(); } catch (e) {}
      if (status) setText(status, "内容已选中，可手动复制后发微信；也可以直接拨打上面的电话。");
    });
    box.appendChild(retry);

    return box;
  }

  function handleSubmit(event) {
    var form = event.target;
    if (!form || typeof form.closest !== "function") return;
    var match = form.closest("[data-lead-form]");
    if (!match) return;

    event.preventDefault();

    var name = fieldValue(form, "name");
    var phoneRaw = fieldValue(form, "phone");
    var phone = normalizePhone(phoneRaw);
    var city = fieldValue(form, "city");
    var area = fieldValue(form, "area");
    var message = fieldValue(form, "message");

    clearError(form);

    if (!name) {
      showError(form, "请填写您的姓名", form.querySelector('[name="name"]'));
      return;
    }
    if (!PHONE_RE.test(phone)) {
      showError(form, "请填写正确的 11 位手机号", form.querySelector('[name="phone"]'));
      return;
    }

    var payload = {
      name: name,
      phone: phone,
      city: city,
      area: area,
      message: message,
      source_page: window.location.pathname + window.location.search,
      page_type: getParam("type") || "other",
      topic: getParam("from") || "",
      origin_page: getParam("url") || "",
      ts: new Date().toISOString(),
      ua: window.navigator.userAgent
    };

    var fallbackData = {
      name: name,
      phone: phone,
      city: city,
      area: area,
      message: message,
      source_page: payload.source_page,
      topic: payload.topic,
      origin_page: payload.origin_page
    };

    var controller = null;
    var timer = null;
    var timedOut = false;
    var init = {};
    if (typeof window.AbortController === "function") {
      controller = new window.AbortController();
      init.signal = controller.signal;
    }

    var submitBtn = form.querySelector('button[type="submit"]');
    var originalLabel = submitBtn ? submitBtn.textContent : "";
    if (submitBtn) {
      submitBtn.disabled = true;
      setText(submitBtn, "提交中…");
    }

    function done() {
      if (timer) clearTimeout(timer);
      if (submitBtn) {
        submitBtn.disabled = false;
        setText(submitBtn, originalLabel);
      }
    }

    // isEndpointFailure：只有「真的打到了 formsubmit 端点并且失败」才算端点故障。
    // 不走 formsubmit 的表单（usesFormSubmit 为 false）降级时**不能**记失败 ——
    // 否则一个跟端点无关的表单会把熔断记忆写脏，让真正走端点的访客白白被压到 1.5s。
    function degrade(reason, isEndpointFailure) {
      if (timedOut) return; // 超时降级已触发，避免被后续 catch 覆盖
      done();
      if (isEndpointFailure) markEndpointFailed();
      var old = form.querySelector(".aiq-lead-fallback");
      if (old && old.parentNode) old.parentNode.removeChild(old);
      var ok = form.querySelector(".aiq-lead-ok");
      if (ok && ok.parentNode) ok.parentNode.removeChild(ok);
      showFallback(form, fallbackData, reason);
    }

    // 端点已知挂着（TTL 内失败过）⇒ 等待窗口从 6s 压到 1.5s，
    // 让访客早 4.5 秒看到可用的交付通道（邮件/短信/电话/微信）。
    var waitMs = endpointRecentlyFailed() ? SHORT_TIMEOUT_MS : TIMEOUT_MS;

    timer = setTimeout(function () {
      timedOut = true;
      if (controller) {
        try { controller.abort(); } catch (e) {}
      }
      done();
      markEndpointFailed();
      var old = form.querySelector(".aiq-lead-fallback");
      if (old && old.parentNode) old.parentNode.removeChild(old);
      var ok = form.querySelector(".aiq-lead-ok");
      if (ok && ok.parentNode) ok.parentNode.removeChild(ok);
      showFallback(form, fallbackData, "提交超时，请用下面的方式发送。");
    }, waitMs);

    if (!usesFormSubmit(form)) {
      degrade("在线提交没有被接收，请用下面的方式发送。", false);
      return;
    }

    var formId = formIdOf(form);
    var body = {
      _subject: emailSubject(formId, payload.topic),
      _template: "table",
      _captcha: "false",
      _honey: rawFieldValue(form, "_honey"),
      _url: window.location.href,
      "姓名": name,
      "电话": phone,
      "项目城市": city || "（未填）",
      "面积": area || "（未填）",
      "需求": message || "（未填）",
      "表单": formId,
      "页面": window.location.href
    };
    if (payload.topic) body["咨询主题"] = payload.topic;
    if (payload.origin_page) body["来源落地页"] = payload.origin_page;
    if (payload.page_type && payload.page_type !== "other") body["页面类型"] = payload.page_type;

    fetch(FORMSUBMIT_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Accept": "application/json"
      },
      body: JSON.stringify(body),
      signal: init.signal
    })
      .then(function (res) {
        return res.text().then(function (text) {
          return { ok: res.ok, status: res.status, text: text };
        });
      })
      .then(function (r) {
        if (timedOut) return;
        if (!r.ok) {
          degrade("服务器未正常接收（HTTP " + r.status + "），请用下面的方式发送。", true);
          return;
        }
        var json = null;
        try {
          json = JSON.parse(r.text);
        } catch (e) {
          json = null;
        }
        if (!isFormSubmitSuccess(json)) {
          degrade("在线提交没有被接收，请用下面的方式发送。", true);
          return;
        }
        done();
        clearEndpointFailed();
        var fb = form.querySelector(".aiq-lead-fallback");
        if (fb && fb.parentNode) fb.parentNode.removeChild(fb);
        var oldOk = form.querySelector(".aiq-lead-ok");
        if (oldOk && oldOk.parentNode) oldOk.parentNode.removeChild(oldOk);
        showOk(form, json.code);
        if (typeof window.aiqAnalytics === "undefined") window.aiqAnalytics = [];
        window.aiqAnalytics.push({ action: "lead_form_success", code: json.code || "" });
      })
      .catch(function () {
        degrade("网络或服务异常，请用下面的方式发送。", true);
      });
  }

  document.addEventListener("submit", handleSubmit);
})();
