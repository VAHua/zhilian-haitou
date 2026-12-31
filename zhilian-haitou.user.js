// ==UserScript==
// @name         AI-智联招聘海投助手
// @namespace    vah-zhilian-assistant
// @version      1.7.21
// @description  VAH 出品的智联招聘 AI 求职工作台：PDF/Word/TXT 简历 AI 分析、个性化开场白、结构化 AI 回复、HR 拒绝识别、智能简历发送、官方经验学历筛选、投递去重与投递数据可视化、定时投递、投递完成后自动关机、跨城市任务队列与断点续投、风控分级与验证码暂停通知、HR 在线优先与匹配度排序、关键消息提醒与人工接管、日志导出与运行状态、配置备份与 Android 模块互通、诊断与帮助中心
// @author       VAH
// @copyright    Copyright (c) 2026 VAH
// @license      GPL-3.0-or-later; https://www.gnu.org/licenses/gpl-3.0.txt
// @match        https://www.zhaopin.com/*
// @match        https://sou.zhaopin.com/*
// @match        https://i.zhaopin.com/*
// @updateURL    https://raw.githubusercontent.com/VAHua/zhilian-haitou/main/zhilian-haitou.meta.js
// @downloadURL  https://raw.githubusercontent.com/VAHua/zhilian-haitou/main/zhilian-haitou.user.js
// @homepageURL  https://github.com/VAHua/zhilian-haitou
// @supportURL   https://github.com/VAHua/zhilian-haitou/issues
// @grant        GM_xmlhttpRequest
// @grant        GM_openInTab
// @run-at       document-start
// @icon         https://www.zhaopin.com/favicon.ico
// @connect      vah-activation.dtvery666666.workers.dev
// @connect      *
// @connect      zhaopin.com
// @connect      leafboss.top
// @noframes
// @require      https://cdnjs.cloudflare.com/ajax/libs/crypto-js/4.1.1/crypto-js.min.js
// @require      https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js
// ==/UserScript==

/*
 * Copyright (c) 2026 VAH
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */
(function () {
  "use strict";

  // ==================== 后台 / 息屏定时器适配 ====================
  // 浏览器会节流隐藏标签页、最小化窗口中的主线程定时器（先降到 1 秒，约 5 分钟后可能降到 1 分钟），
  // 导致自动投递与智能沟通在后台或关闭屏幕后停摆。脚本自身的定时器改由 Web Worker 调度，
  // 主线程只接收消息回调；若 Worker 不可用则自动回退到原生定时器。
  const __bgNativeSetTimeout = window.setTimeout.bind(window);
  const __bgNativeClearTimeout = window.clearTimeout.bind(window);
  const __bgNativeSetInterval = window.setInterval.bind(window);
  const __bgNativeClearInterval = window.clearInterval.bind(window);
  const __bgTimers = new Map();
  let __bgSeq = 0;
  let __bgWorker = null;
  let __bgWorkerStatus = "idle";

  function __bgFallbackTimers() {
    const now = Date.now();
    __bgTimers.forEach((entry, id) => {
      if (entry.fallback) return;
      entry.fallback = true;
      const run = () => {
        if (!entry.repeat) __bgTimers.delete(id);
        if (entry.cancelled) return;
        try {
          entry.fn(...entry.args);
        } catch (error) {
          console.error("[VAH] 定时器回调出错:", error);
        }
      };
      if (entry.repeat) {
        entry.nativeId = __bgNativeSetInterval(run, Math.max(4, entry.ms));
      } else {
        entry.nativeId = __bgNativeSetTimeout(run, Math.max(0, entry.dueAt - now));
      }
    });
  }

  function __bgStartWorker() {
    if (__bgWorkerStatus !== "idle") return;
    if (
      typeof Worker === "undefined" ||
      typeof Blob === "undefined" ||
      typeof URL === "undefined" ||
      typeof URL.createObjectURL !== "function"
    ) {
      __bgWorkerStatus = "failed";
      return;
    }
    __bgWorkerStatus = "starting";
    const workerCode = [
      "var bgTimers = new Map();",
      "self.postMessage({ __bgReady: true });",
      "self.onmessage = function (event) {",
      "  var data = event.data || {};",
      "  if (data.cmd === 'clear') {",
      "    var existing = bgTimers.get(data.id);",
      "    if (existing !== undefined) { clearTimeout(existing); clearInterval(existing); bgTimers.delete(data.id); }",
      "    return;",
      "  }",
      "  var delay = Math.max(0, Number(data.ms) || 0);",
      "  if (data.repeat) {",
      "    var intervalId = setInterval(function () { self.postMessage(data.id); }, Math.max(1, delay));",
      "    bgTimers.set(data.id, intervalId);",
      "  } else {",
      "    var timeoutId = setTimeout(function () { bgTimers.delete(data.id); self.postMessage(data.id); }, delay);",
      "    bgTimers.set(data.id, timeoutId);",
      "  }",
      "};",
    ].join("\n");

    const bindWorker = (worker) => {
      worker.onmessage = (event) => {
        const data = event && event.data;
        if (data && data.__bgReady) {
          __bgWorkerStatus = "ready";
          return;
        }
        const entry = __bgTimers.get(data);
        if (!entry) return;
        if (!entry.repeat) __bgTimers.delete(data);
        if (entry.cancelled) return;
        try {
          if (typeof entry.fn === "function") entry.fn(...entry.args);
        } catch (error) {
          console.error("[VAH] 定时器回调出错:", error);
        }
      };
      worker.onerror = () => {
        __bgWorkerStatus = "failed";
        try {
          worker.terminate();
        } catch (error) {
          // 忽略终止异常
        }
        if (__bgWorker === worker) __bgWorker = null;
        __bgFallbackTimers();
      };
      return worker;
    };

    try {
      const blobUrl = URL.createObjectURL(new Blob([workerCode], { type: "text/javascript" }));
      __bgWorker = bindWorker(new Worker(blobUrl));
      try {
        URL.revokeObjectURL(blobUrl);
      } catch (error) {
        // 忽略释放异常
      }
    } catch (error) {
      try {
        __bgWorker = bindWorker(
          new Worker(
            "data:text/javascript;charset=utf-8," + encodeURIComponent(workerCode)
          )
        );
      } catch (fallbackError) {
        __bgWorkerStatus = "failed";
        __bgWorker = null;
      }
    }
  }

  function __bgSchedule(fn, ms, args, repeat) {
    if (typeof fn !== "function") {
      return repeat
        ? __bgNativeSetInterval(fn, ms)
        : __bgNativeSetTimeout(fn, ms);
    }
    if (__bgWorkerStatus === "idle") __bgStartWorker();
    const id = ++__bgSeq;
    const delay = Math.max(0, Number(ms) || 0);
    if (__bgWorkerStatus === "ready" && __bgWorker) {
      const entry = {
        fn,
        args,
        ms: delay,
        repeat,
        dueAt: Date.now() + delay,
        fallback: false,
        cancelled: false,
        nativeId: null,
      };
      __bgTimers.set(id, entry);
      try {
        __bgWorker.postMessage({ id: id, ms: delay, repeat: repeat });
        return id;
      } catch (error) {
        __bgTimers.delete(id);
        __bgWorkerStatus = "failed";
        __bgFallbackTimers();
      }
    }
    if (repeat) {
      const nativeId = __bgNativeSetInterval(() => {
        try {
          fn(...args);
        } catch (error) {
          console.error("[VAH] 定时器回调出错:", error);
        }
      }, Math.max(4, delay));
      __bgTimers.set(id, {
        fn,
        args,
        ms: delay,
        repeat: true,
        fallback: true,
        nativeId,
      });
      return id;
    }
    const nativeId = __bgNativeSetTimeout(() => {
      __bgTimers.delete(id);
      try {
        fn(...args);
      } catch (error) {
        console.error("[VAH] 定时器回调出错:", error);
      }
    }, delay);
    __bgTimers.set(id, {
      fn,
      args,
      ms: delay,
      repeat: false,
      fallback: true,
      nativeId,
    });
    return id;
  }

  function __bgClear(id) {
    const entry = __bgTimers.get(id);
    if (entry) {
      entry.cancelled = true;
      __bgTimers.delete(id);
      if (entry.fallback) {
        __bgNativeClearTimeout(entry.nativeId);
        __bgNativeClearInterval(entry.nativeId);
      } else if (__bgWorkerStatus === "ready" && __bgWorker) {
        try {
          __bgWorker.postMessage({ cmd: "clear", id: id });
        } catch (error) {
          // 忽略取消失败
        }
      }
      return;
    }
    __bgNativeClearTimeout(id);
    __bgNativeClearInterval(id);
  }

  function setTimeout(fn, ms, ...args) {
    return __bgSchedule(fn, ms, args, false);
  }
  function clearTimeout(id) {
    __bgClear(id);
  }
  function setInterval(fn, ms, ...args) {
    return __bgSchedule(fn, ms, args, true);
  }
  function clearInterval(id) {
    __bgClear(id);
  }

  try {
    __bgStartWorker();
  } catch (error) {
    __bgWorkerStatus = "failed";
  }


  /**
   * @typedef {Object} HRInteraction
   * @property {string} hrKey - HR唯一标识
   * @property {boolean} hasGreeted - 是否已打招呼
   * @property {boolean} hasSentResume - 是否已发送简历
   * @property {boolean} hasSentImageResume - 是否已发送图片简历
   */

  /**
   * @typedef {Object} JobInfo
   * @property {string} jobId - 职位ID
   * @property {string} title - 职位标题
   * @property {string} company - 公司名称
   * @property {string} salary - 薪资范围
   * @property {string} location - 工作地点
   * @property {string} hrKey - HR标识
   */

  /**
   * @typedef {Object} GreetingItem
   * @property {string} id - 问候语ID
   * @property {string} content - 问候语内容
   */

  /**
   * @typedef {Object} ImageResume
   * @property {string} id - 图片简历ID
   * @property {string} name - 图片简历名称
   * @property {string} data - Base64编码的图片数据
   */

  /**
   * @typedef {Object} ErrorInfo
   * @property {string} message - 错误消息
   * @property {string} stack - 错误堆栈
   * @property {string} context - 错误上下文
   * @property {string} timestamp - 时间戳
   */

  const CONFIG = {
    BASIC_INTERVAL: 1000,
    OPERATION_INTERVAL: 1200,

    DELAYS: {
      SHORT: 30,
      MEDIUM_SHORT: 200,
    },
    MINI_ICON_SIZE: 40,
    STORAGE_KEYS: {
      PROCESSED_HRS: "processedHRs",
      SENT_GREETINGS_HRS: "sentGreetingsHRs",
      SENT_RESUME_HRS: "sentResumeHRs",
      SENT_IMAGE_RESUME_HRS: "sentImageResumeHRs",
      AI_REPLY_COUNT: "aiReplyCount",
      LAST_AI_DATE: "lastAiDate",
    },
    STORAGE_LIMITS: {
      PROCESSED_HRS: 500,
      SENT_GREETINGS_HRS: 500,
      SENT_RESUME_HRS: 300,
      SENT_IMAGE_RESUME_HRS: 300,
    },

    API: {
      TIMEOUT: 10000,
      // 激活校验与公司评论接口地址。如需完全独立运营 VIP，请替换为你的后端地址
      BASE_URL: 'https://leafboss.top/api',
      RETRY_COUNT: 3,
      RETRY_DELAY: 1000
    },

    UI: {
      MINI_ICON_SIZE: 40,
      ANIMATION_DURATION: 300,
      DEBOUNCE_DELAY: 300
    },

    PERFORMANCE: {
      DOM_CACHE_MAX_AGE: 5000,
      BATCH_SIZE: 10,
      CONCURRENT_LIMIT: 3
    }
  };

  // VAH 品牌与 VIP 配置：替换成你自己的购买链接和价格文案即可
  const BRAND = {
    prefix: "AI-智联",
    name: "AI-智联招聘海投助手",
    chatName: "AI-智联智能聊天",
    author: "VAH",
    tagline: "简历驱动 · 智能投递",
    chatTagline: "简历驱动 · 智能沟通",
    version: "1.7.21",
    copyright: "© 2026 VAH",
  };

  // 友情链接：VAH 同系列脚本与 Xposed 模块（面板「友情链接」弹窗展示）
  const FRIEND_LINKS = [
    {
      title: "同系列脚本",
      items: [
        {
          name: "AI-BOSS直聘海投助手",
          desc: "BOSS直聘 · 液态玻璃 AI 求职工作台",
          links: [
            {
              label: "Greasy Fork",
              url: "https://greasyfork.org/zh-CN/scripts/611004-ai-boss%E6%B5%B7%E6%8A%95%E5%8A%A9%E6%89%8B",
            },
            {
              label: "ScriptCat",
              url: "https://scriptcat.org/zh-CN/script-show-page/9655",
            },
          ],
        },
        {
          name: "AI-智联招聘海投助手",
          desc: "智联招聘 · 液态玻璃 AI 求职工作台",
          links: [
            {
              label: "Greasy Fork",
              url: "https://greasyfork.org/zh-CN/scripts/611163-ai-%E6%99%BA%E8%81%94%E6%B5%B7%E6%8A%95%E5%8A%A9%E6%89%8B",
            },
            {
              label: "ScriptCat",
              url: "https://scriptcat.org/zh-CN/script-show-page/9670",
            },
          ],
        },
        {
          name: "AI-猎聘海投助手",
          desc: "猎聘 · 液态玻璃 AI 求职工作台",
          links: [
            {
              label: "Greasy Fork",
              url: "https://greasyfork.org/zh-CN/scripts/613712-ai-%E7%8C%8E%E8%81%98%E6%B5%B7%E6%8A%95%E5%8A%A9%E6%89%8B",
            },
            {
              label: "ScriptCat",
              url: "https://scriptcat.org/zh-CN/script-show-page/9923",
            },
          ],
        },
        {
          name: "AI-前程无忧51job海投助手",
          desc: "前程无忧51job · 液态玻璃 AI 求职工作台",
          links: [
            {
              label: "Greasy Fork",
              url: "https://greasyfork.org/zh-CN/scripts/613832-ai-%E5%89%8D%E7%A8%8B%E6%97%A0%E5%BF%A751job%E6%B5%B7%E6%8A%95%E5%8A%A9%E6%89%8B",
            },
            {
              label: "ScriptCat",
              url: "https://scriptcat.org/zh-CN/script-show-page/9935",
            },
          ],
        },
        {
          name: "AI-鱼泡招聘海投助手",
          desc: "鱼泡招聘 · 液态玻璃 AI 求职工作台",
          links: [
            {
              label: "Greasy Fork",
              url: "https://greasyfork.org/zh-CN/scripts/613833-ai-%E9%B1%BC%E6%B3%A1%E6%8B%9B%E8%81%98%E6%B5%B7%E6%8A%95%E5%8A%A9%E6%89%8B",
            },
            {
              label: "ScriptCat",
              url: "https://scriptcat.org/zh-CN/script-show-page/9936",
            },
          ],
        },
      ],
    },
    {
      title: "Xposed 模块",
      items: [
        {
          name: "BOSS 直聘 Xposed 模块",
          desc: "BOSS直聘客户端 Xposed 模块 · 源码仓库与发布仓库",
          links: [
            {
              label: "VAHua/BossAuto",
              url: "https://github.com/VAHua/BossAuto",
            },
            {
              label: "Xposed 发布仓库",
              url: "https://github.com/Xposed-Modules-Repo/io.github.vahuaer.bosshelper",
            },
          ],
        },
        {
          name: "智联招聘 Xposed 模块",
          desc: "智联招聘客户端 Xposed 模块 · 源码仓库与发布仓库",
          links: [
            {
              label: "VAHua/ZhilianAuto",
              url: "https://github.com/VAHua/ZhilianAuto",
            },
            {
              label: "Xposed 发布仓库",
              url: "https://github.com/Xposed-Modules-Repo/io.github.vahuaer.zhilianhelper",
            },
          ],
        },
      ],
    },
  ];

  const VIP = {
    monthlyDays: 30,
    plans: {
      monthly: {
        name: "单端月卡",
        buttonText: "购买单端月卡",
        tag: "单端",
        priceText: "￥9.9",
        unit: "/ 30天",
        note: "仅限 智联 脚本使用，30 天内有效",
        purchaseUrl: "https://www.qianxun1688.com/details/16861167",
      },
      permanent: {
        name: "单端永久卡",
        buttonText: "购买单端永久卡",
        tag: "单端",
        priceText: "￥19.9",
        unit: "/ 永久",
        note: "仅限 智联 脚本使用，长期有效",
        purchaseUrl: "https://www.qianxun1688.com/details/6E4439B3",
      },
      universalMonthly: {
        name: "全平台通用月卡",
        buttonText: "购买通用月卡",
        tag: "五端通用",
        priceText: "￥39.9",
        unit: "/ 30天",
        note: "BOSS、智联、猎聘、前程无忧、鱼泡五个脚本通用，各激活一次",
        purchaseUrl: "https://www.qianxun1688.com/details/ECDE1902",
      },
      universalPermanent: {
        name: "全平台通用永久卡",
        buttonText: "购买通用永久卡",
        tag: "五端最划算",
        priceText: "￥59.9",
        unit: "/ 永久",
        note: "BOSS、智联、猎聘、前程无忧、鱼泡五个脚本通用，长期有效",
        purchaseUrl: "https://www.qianxun1688.com/details/81549B42",
      },
    },
  };

  // 在线激活核销服务（Cloudflare Worker + D1）：卡密首次激活后即绑定当前设备并作废
  const ACTIVATION_API_BASE = "https://vah-activation.dtvery666666.workers.dev";
  const ACTIVATION_PRODUCT = "zhilian";
  const VAH_DEVICE_KEY = "vahDeviceId";

  // 常见 OpenAI 兼容模型服务商预设（用户仍可自由修改 Base URL 与模型名称）
  // 服务商预设：按 2026-12 各服务商官方文档更新 Base URL 与默认模型
  const AI_PROVIDERS = {
    deepseek: {
      name: "DeepSeek",
      baseUrl: "https://api.deepseek.com",
      defaultModel: "deepseek-flash",
      models: ["deepseek-flash", "deepseek-v4-pro"],
    },
    openai: {
      name: "OpenAI",
      baseUrl: "https://api.openai.com/v1",
      defaultModel: "gpt-6-luna",
      models: [
        "gpt-6-luna",
        "gpt-6.3-astra",
        "gpt-6.2-sol",
        "gpt-6.1-terra",
        "gpt-5.4-mini",
      ],
    },
    gemini: {
      name: "Google Gemini",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
      defaultModel: "gemini-4-hydrogen",
      models: [
        "gemini-4-hydrogen",
        "gemini-4-neon",
        "gemini-4-carbon",
        "gemini-3.8-flash",
        "gemini-3.6-flash",
        "gemini-3.5-flash-lite",
      ],
    },
    qwen: {
      name: "通义千问 / 阿里百炼",
      baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
      defaultModel: "qwen3.7-plus",
      models: [
        "qwen3.7-plus",
        "qwen3.8-flash",
        "qwen4-max",
        "qwen3.8-max",
        "qwen3.7-max",
        "qwen3.7-flash",
      ],
    },
    kimi: {
      name: "Kimi / 月之暗面",
      baseUrl: "https://api.moonshot.cn/v1",
      defaultModel: "kimi-k3.1-pro",
      models: ["kimi-k3.1-pro", "kimi-k3.1-pro-highspeed", "kimi-k3"],
    },
    zhipu: {
      name: "智谱 GLM",
      baseUrl: "https://open.bigmodel.cn/api/paas/v4",
      defaultModel: "glm-5.3-flash",
      models: ["glm-5.3-flash", "glm-5.4", "glm-5.3", "glm-5.3-flashx"],
    },
    siliconflow: {
      name: "硅基流动 SiliconFlow",
      baseUrl: "https://api.siliconflow.cn/v1",
      defaultModel: "deepseek-ai/DeepSeek-V4-Flash",
      models: [
        "deepseek-ai/DeepSeek-V4-Flash",
        "deepseek-ai/DeepSeek-V4-Pro",
        "deepseek-ai/DeepSeek-V3.2",
        "zai-org/GLM-5.2",
        "Qwen/Qwen3.5-4B",
      ],
    },
    spark: {
      name: "讯飞星火 / 星辰 MaaS",
      baseUrl: "https://tokens.xf-yun.com/v1",
      defaultModel: "deepseek-v41-flash",
      models: [
        "deepseek-v41-flash",
        "glm-5.3",
        "qwen38-flash-next-fp8",
        "qwen38-27b",
        "qwen36-35b-a3b",
      ],
    },
    qianfan: {
      name: "百度千帆",
      baseUrl: "https://qianfan.baidubce.com/v2",
      defaultModel: "ernie-5.5-flash-preview",
      models: [
        "ernie-5.5-flash-preview",
        "ernie-light-dt-1.0",
        "deepseek-v4.1-flash-1017",
        "deepseek-v4-pro-0813",
        "glm-5.4",
      ],
    },
    volcengine: {
      name: "火山引擎（豆包 Ark）",
      baseUrl: "https://ark.cn-beijing.volces.com/api/v3",
      defaultModel: "doubao-seed-2-2-turbo-261215",
      models: [
        "doubao-seed-2-2-turbo-261215",
        "doubao-seed-evolving",
        "doubao-seed-2-1-pro-260915",
        "doubao-seed-2-1-lite-260915",
        "doubao-seed-2-1-turbo-260628",
        "deepseek-v4-1-flash-261214",
        "glm-5-4-261123",
        "kimi-k3-1-pro-261024",
      ],
    },
    // OpenCode Go：基础 Go 订阅包含的 31 个模型（按 opencode.ai/zh/console/go 页面预设）
    opencode: {
      name: "OpenCode Go",
      baseUrl: "https://opencode.ai/inference/go/openai/v1",
      defaultModel: "deepseek-v4.1-flash",
      models: [
        "deepseek-v4.1-flash",
        "deepseek-v4-pro",
        "glm-5.4",
        "glm-5.3",
        "glm-5.3-flash",
        "kimi-k3.1-pro",
        "kimi-k3",
        "claude-haiku-5-5",
        "gpt-6-luna",
        "gpt-5.6-luna",
        "gemini-4-argon",
        "grok-4.7",
        "qwen4-max",
        "qwen3.8-max",
        "qwen3.8-flash",
        "qwen3.7-plus",
        "minimax-m4",
        "minimax-m3.1-flash",
        "minimax-m3",
        "mimo-v2.6-pro",
        "mimo-v2.6-flash",
        "muse-ember-1.1",
        "muse-spark-1.3-contributor",
        "muse-spark-1.2-contributor",
        "hy4",
        "hy4-flash",
        "step-5",
        "longcat-2.5",
        "beam-contributor",
        "iceman-contributor-free",
        "subq-savant-1.4-free",
      ],
    },
    minimax: {
      name: "MiniMax",
      baseUrl: "https://api.minimax.cn/v1",
      defaultModel: "MiniMax-M3.1-Flash",
      models: [
        "MiniMax-M3.1-Flash",
        "MiniMax-M4",
        "MiniMax-M4-Highspeed",
        "MiniMax-M3",
        "DeepSeek-Flash",
      ],
    },
    openrouter: {
      name: "OpenRouter",
      baseUrl: "https://openrouter.ai/api/v1",
      defaultModel: "deepseek/deepseek-v4.1-flash-1214",
      models: [
        "deepseek/deepseek-v4.1-flash-1214",
        "openai/gpt-6.2-sol",
        "openai/gpt-6.3-astra",
        "google/gemini-4-neon",
        "anthropic/claude-sonnet-5.5",
        "moonshotai/kimi-k3.1-pro",
        "z-ai/glm-5.4",
        "qwen/qwen3.8-flash-next",
      ],
    },
    custom: {
      name: "自定义（OpenAI 兼容接口）",
      baseUrl: "",
      defaultModel: "",
      models: [],
    },
  };

  // 旧版预设兼容：仅当保存的 API 地址/模型仍是旧版预设默认值时自动迁移，不覆盖自定义配置
  const LEGACY_AI_PRESETS = {
    deepseek: {
      baseUrls: ["https://api.deepseek.com/v1", "https://api.deepseek.com"],
      models: {
        "deepseek-chat": "deepseek-flash",
        "deepseek-reasoner": "deepseek-v4-pro",
      },
    },
    openai: {
      baseUrls: ["https://api.openai.com/v1"],
      models: { "gpt-4o-mini": "gpt-6-luna" },
    },
    kimi: {
      baseUrls: ["https://api.moonshot.cn/v1"],
      models: {
        "moonshot-v1-8k": "kimi-k3.1-pro",
        "kimi-latest": "kimi-k3.1-pro",
      },
    },
    zhipu: {
      baseUrls: ["https://open.bigmodel.cn/api/paas/v4"],
      models: { "glm-4-flash": "glm-5.3-flash" },
    },
    siliconflow: {
      baseUrls: ["https://api.siliconflow.cn/v1"],
      models: { "Qwen/Qwen2.5-7B-Instruct": "deepseek-ai/DeepSeek-V4-Flash" },
    },
    spark: {
      baseUrls: ["https://spark-api-open.xf-yun.com/v1"],
      models: {
        lite: "deepseek-v41-flash",
        "generalv3.5": "deepseek-v41-flash",
        "4.0Ultra": "deepseek-v41-flash",
        "max-32k": "deepseek-v41-flash",
      },
    },
    qianfan: {
      baseUrls: ["https://qianfan.baidubce.com/v2"],
      models: { "ernie-speed-128k": "ernie-5.5-flash-preview" },
    },
    volcengine: {
      baseUrls: ["https://ark.cn-beijing.volces.com/api/v3"],
      models: {
        "doubao-1-5-pro-32k-250115": "doubao-seed-2-2-turbo-261215",
        "doubao-1-5-lite-32k-250115": "doubao-seed-2-2-turbo-261215",
        "doubao-seed-1-6-250615": "doubao-seed-2-2-turbo-261215",
      },
    },
  };

  function migrateLegacyAISettings(ai) {
    const source = ai || {};
    const key = source.provider;
    const legacy =
      key && AI_PROVIDERS[key] ? LEGACY_AI_PRESETS[key] : null;
    if (!legacy) return source;
    const preset = AI_PROVIDERS[key];
    const normalize = (value) =>
      String(value || "")
        .trim()
        .replace(/\/+$/, "");
    const baseUrl = normalize(source.baseUrl);
    const model = String(source.model || "").trim();
    const legacyBases = (legacy.baseUrls || []).map(normalize);
    const baseIsPreset = !!baseUrl && legacyBases.includes(baseUrl);
    const presetBase = normalize(preset.baseUrl);
    let nextBaseUrl = source.baseUrl || "";
    let nextModel = source.model || "";

    if (baseIsPreset) {
      if (preset.baseUrl && baseUrl !== presetBase) {
        nextBaseUrl = preset.baseUrl;
      }
      if (!model || (legacy.models && legacy.models[model])) {
        nextModel =
          (legacy.models && legacy.models[model]) ||
          preset.defaultModel ||
          "";
      }
    } else if (!baseUrl && model && legacy.models && legacy.models[model]) {
      nextModel = legacy.models[model] || preset.defaultModel || "";
    }
    return Object.assign({}, source, {
      baseUrl: nextBaseUrl,
      model: nextModel,
    });
  }

  function describeAIErrorMessage(message, status) {
    const raw = String(message || "").trim();
    const text = raw || `HTTP ${status || "错误"}`;
    const balancePattern =
      /insufficient[_\s-]*(?:balance|quota|funds)|balance[_\s-]*(?:is\s*)?(?:not enough|insufficient)|exceeded your current quota|billing|arrearage|account[_\s-]*(?:is\s*)?(?:overdue|suspended)|余额不足|欠费|请充值/i;
    if (Number(status) === 402 || balancePattern.test(text)) {
      return `${text}（提示：当前 API 账户余额或额度不足，请到服务商控制台充值/续费，或更换有可用额度的 API Key）`;
    }
    return text;
  }

  const DEFAULT_AI_ROLE =
    "你是求职的应届生正在面对HR，回复需满足：20字内，编造专业对口/实习经验/证书任一岗位优势；被问个人信息或岗位条件，直接配合提供合理数据；全程积极真诚无拒绝言辞。";

  function loadAISettingsFromStorage() {
    return migrateLegacyAISettings({
      provider: localStorage.getItem("aiProvider") || "deepseek",
      baseUrl: localStorage.getItem("aiBaseUrl") || "",
      apiKey: localStorage.getItem("aiApiKey") || "",
      model: localStorage.getItem("aiModel") || "",
      temperature: localStorage.getItem("aiTemperature") || "",
      maxTokens:
        parseInt(localStorage.getItem("aiMaxTokens") || "512", 10) || 512,
      role: localStorage.getItem("aiRole") || DEFAULT_AI_ROLE,
    });
  }

  // 简历与投递数据相关常量
  const RESUME_STORAGE_KEY = "resumeLibrary";
  const APPLY_RECORDS_KEY = "applyRecords";
  const APPLIED_COMPANIES_KEY = "appliedCompanies";
  const ENDED_HRS_KEY = "endedHRs";
  const MAX_RESUME_COUNT = 8;
  const MAX_RESUME_TEXT_LENGTH = 20000;
  const MAX_CHAT_HISTORY_MESSAGES = 20;
  const MAX_CHAT_HISTORY_CHARS = 6000;
  const MAX_APPLY_RECORDS = 1000;

  // 智联官方经验 / 学历分类（对应当前职位卡片上的官方标签）
  const OFFICIAL_EXPERIENCE_OPTIONS = [
    { value: "不限", text: "不限（不过滤）" },
    { value: "在校/应届", text: "在校/应届" },
    { value: "1年以内", text: "1年以内" },
    { value: "1-3年", text: "1-3年" },
    { value: "3-5年", text: "3-5年" },
    { value: "5-10年", text: "5-10年" },
    { value: "10年以上", text: "10年以上" },
  ];
  const OFFICIAL_EDUCATION_OPTIONS = [
    { value: "不限", text: "不限（不过滤）" },
    { value: "高中", text: "高中及以下" },
    { value: "大专", text: "大专" },
    { value: "本科", text: "本科" },
    { value: "硕士", text: "硕士" },
    { value: "博士", text: "博士" },
  ];

  // AI 结构化判断提示词：要求模型只返回 JSON
  const STRUCTURED_REPLY_PROMPT = `【结构化判断要求】
你需要同时完成两件事：判断当前对话走向，并生成要发给 HR 的回复。
只输出一个合法的 JSON 对象，不要输出 Markdown 代码块或任何额外解释，格式如下：
{"status":"continue","reply":"发给 HR 的中文回复","inviteInterview":false,"sendResume":false,"reason":"简要判断依据"}
字段说明：
- status：只能是 continue、hr_rejected、decline 三者之一。
  - continue：继续沟通，正常回复 HR；
  - hr_rejected：HR 已明确拒绝（如不合适、已招满、岗位关闭、暂不考虑、不符合要求等）；
  - decline：岗位明显不符合求职者条件或期望，需要礼貌婉拒（如薪资/地点/岗位方向完全不匹配）。
- reply：status 为 continue 时必须填写的回复内容，简洁自然、贴合简历与岗位，20-60 字为宜，不要编造简历中不存在的关键事实；status 为 hr_rejected 或 decline 时必须为空字符串 ""。
- inviteInterview：布尔值，HR 是否在约面试或确认到岗/面试时间。
- sendResume：布尔值，本轮是否需要发送简历（HR 索要简历，或已到适合主动发简历的阶段）。
- reason：一句话说明判断依据（20 字以内）。`;

  function updateAIModelOptions(providerKey, selectedModel) {
    const select = document.getElementById("ai-model-select");
    const preset = AI_PROVIDERS[providerKey] || AI_PROVIDERS.custom;
    const models = Array.isArray(preset.models) ? preset.models.slice() : [];
    if (!select) return models;
    select.innerHTML = "";
    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = models.length
      ? "请选择预设模型"
      : "自定义接口（请手动输入模型）";
    placeholder.disabled = true;
    select.appendChild(placeholder);
    models.forEach((model) => {
      const option = document.createElement("option");
      option.value = model;
      option.textContent = model;
      select.appendChild(option);
    });
    const target = String(selectedModel || preset.defaultModel || "").trim();
    select.value = models.includes(target) ? target : "";
    select.disabled = models.length === 0;
    return models;
  }

  const APP_CSS = `
:root {
  /* 液态玻璃（Liquid Glass）设计令牌 */
  --bhp-font: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif;
  --bhp-paper: #F3F2ED;
  --bhp-ink: #202929;
  --bhp-scene: #25414A;
  --bhp-mist: #E4EFEB;
  --bhp-glint: rgba(255, 255, 255, 0.72);
  --bhp-focus: #557B79;
  --bhp-text: #202929;
  --bhp-text-2: #3c4a4a;
  --bhp-text-3: #6b7a79;
  --bhp-border: rgba(32, 41, 41, 0.1);
  --bhp-surface: #FCFCFA;
  --bhp-surface-2: #F3F2ED;
  --bhp-shadow: 0 16px 40px rgba(19, 37, 41, 0.18), inset 0 1px 0 rgba(255, 255, 255, 0.78);
  --primary-color: #25414A;
  --primary-rgb: 37, 65, 74;
  --secondary-color: #E4EFEB;
  --accent-color: #557B79;
  --neutral-color: #6b7a79;
  --bhp-primary-2: #557B79;
}

#boss-pro-panel, #boss-pro-panel *, #boss-settings-dialog, #boss-settings-dialog *,
#boss-activation-dialog, #boss-activation-dialog *, #letter-overlay, #letter-overlay *,
#guide-tooltip, #guide-tooltip *, .bhp-toast-stack, .bhp-toast-stack * {
  box-sizing: border-box;
}

#boss-pro-panel button, #boss-settings-dialog button, #boss-activation-dialog button,
#letter-overlay button, #guide-tooltip button {
  font-family: inherit;
}

/* ============ 主面板 ============ */
#boss-pro-panel.bhp-panel {
  position: fixed;
  top: 24px;
  right: 24px;
  width: min(396px, calc(100vw - 24px));
  max-height: calc(100vh - 48px);
  overflow-y: auto;
  overflow-x: hidden;
  display: flex;
  flex-direction: column;
  padding: 16px;
  border-radius: 22px;
  border: 1px solid rgba(226, 232, 240, 0.9);
  background: linear-gradient(180deg, #ffffff 0%, #f8fafc 100%);
  box-shadow: var(--bhp-shadow);
  font-family: var(--bhp-font);
  color: var(--bhp-text);
  z-index: 2147483000;
  cursor: default;
  transition: transform 0.35s cubic-bezier(0.4, 0, 0.2, 1), opacity 0.3s ease;
  scrollbar-width: thin;
  scrollbar-color: #cbd5e1 transparent;
  line-height: 1.45;
}

#boss-pro-panel::-webkit-scrollbar,
.bhp-modal-body::-webkit-scrollbar,
#pro-log::-webkit-scrollbar,
.bhp-comments::-webkit-scrollbar,
.bhp-greetings-list::-webkit-scrollbar,
#recruiter-status-select .select-options::-webkit-scrollbar,
.bhp-welcome::-webkit-scrollbar {
  width: 6px;
  height: 6px;
}
#boss-pro-panel::-webkit-scrollbar-thumb,
.bhp-modal-body::-webkit-scrollbar-thumb,
#pro-log::-webkit-scrollbar-thumb,
.bhp-comments::-webkit-scrollbar-thumb,
.bhp-greetings-list::-webkit-scrollbar-thumb,
#recruiter-status-select .select-options::-webkit-scrollbar-thumb,
.bhp-welcome::-webkit-scrollbar-thumb {
  background: #cbd5e1;
  border-radius: 999px;
}
#boss-pro-panel::-webkit-scrollbar-thumb:hover,
.bhp-modal-body::-webkit-scrollbar-thumb:hover {
  background: #94a3b8;
}

.bhp-panel-top {
  display: flex;
  align-items: center;
  gap: 11px;
  padding: 2px 2px 14px;
  margin-bottom: 14px;
  border-bottom: 1px solid var(--bhp-border);
  cursor: move;
  user-select: none;
}
.bhp-brand {
  display: flex;
  align-items: center;
  gap: 11px;
  min-width: 0;
}
.bhp-brand-icon {
  width: 42px;
  height: 42px;
  flex-shrink: 0;
  border-radius: 13px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: #fff;
  background: linear-gradient(135deg, var(--primary-color), var(--bhp-primary-2));
  box-shadow: 0 8px 18px -6px rgba(var(--primary-rgb), 0.55);
}
.bhp-brand-icon svg {
  width: 23px;
  height: 23px;
  display: block;
}
.bhp-brand-text {
  min-width: 0;
}
.bhp-brand-title {
  margin: 0;
  font-size: 16px;
  font-weight: 800;
  letter-spacing: -0.01em;
  color: var(--bhp-text);
  line-height: 1.25;
  white-space: nowrap;
}
.bhp-brand-accent {
  color: var(--primary-color);
}
.bhp-brand-sub {
  display: block;
  margin-top: 2px;
  font-size: 11px;
  color: var(--bhp-text-3);
  letter-spacing: 0.02em;
}
.bhp-header-actions {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
.bhp-icon-btn {
  width: 32px;
  height: 32px;
  padding: 0;
  border-radius: 10px;
  border: 1px solid var(--bhp-border);
  background: #fff;
  color: var(--bhp-text-2);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: all 0.18s ease;
  outline: none;
}
.bhp-icon-btn svg {
  width: 16px;
  height: 16px;
  display: block;
}
.bhp-icon-btn:hover {
  background: var(--primary-color);
  border-color: var(--primary-color);
  color: #fff;
  transform: translateY(-1px);
  box-shadow: 0 6px 14px -4px rgba(var(--primary-rgb), 0.45);
}
.bhp-icon-btn:active {
  transform: translateY(0);
}
.bhp-icon-btn.is-active {
  color: var(--primary-color);
  background: rgba(var(--primary-rgb), 0.08);
  border-color: rgba(var(--primary-rgb), 0.25);
  cursor: default;
}
.bhp-icon-btn.is-active:hover {
  background: rgba(var(--primary-rgb), 0.08);
  border-color: rgba(var(--primary-rgb), 0.25);
  color: var(--primary-color);
  transform: none;
  box-shadow: none;
}
.bhp-icon-btn:disabled {
  cursor: not-allowed;
}

/* ============ 卡片与表单 ============ */
.bhp-section {
  background: #fff;
  border: 1px solid var(--bhp-border);
  border-radius: 16px;
  padding: 13px;
  margin-bottom: 12px;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.03);
}
.bhp-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 10px;
}
.bhp-section-title {
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.08em;
  color: var(--bhp-text-2);
  text-transform: uppercase;
}
.bhp-section-badge {
  font-size: 10px;
  font-weight: 700;
  padding: 3px 8px;
  border-radius: 999px;
  color: var(--primary-color);
  background: rgba(var(--primary-rgb), 0.08);
}
.bhp-filter-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 10px;
}
.bhp-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}
.bhp-field.is-full {
  grid-column: 1 / -1;
}
.bhp-field-label {
  font-size: 11px;
  font-weight: 700;
  color: var(--bhp-text-2);
  margin: 0;
  display: block;
}
.bhp-input, .bhp-select, .bhp-textarea {
  width: 100%;
  padding: 9px 11px;
  border-radius: 10px;
  border: 1px solid var(--bhp-border);
  background: var(--bhp-surface-2);
  color: var(--bhp-text);
  font-size: 13px;
  font-family: inherit;
  line-height: 1.4;
  outline: none;
  transition: border-color 0.18s ease, box-shadow 0.18s ease, background 0.18s ease;
  box-shadow: none;
  min-height: 0;
  height: auto;
  text-transform: none;
  letter-spacing: normal;
}
.bhp-input::placeholder, .bhp-textarea::placeholder {
  color: #94a3b8;
}
.bhp-input:hover, .bhp-select:hover, .bhp-textarea:hover {
  border-color: #cbd5e1;
  background: #fff;
}
.bhp-input:focus, .bhp-select:focus, .bhp-textarea:focus {
  border-color: var(--primary-color);
  background: #fff;
  box-shadow: 0 0 0 3px rgba(var(--primary-rgb), 0.12);
}
.bhp-textarea {
  resize: vertical;
  min-height: 108px;
  line-height: 1.65;
}
.bhp-textarea.is-locked {
  opacity: 0.55;
  cursor: not-allowed;
  resize: none;
}
.bhp-field-hint {
  margin-top: 9px;
  font-size: 11px;
  line-height: 1.55;
  color: var(--bhp-text-3);
}

/* ============ 按钮 ============ */
.bhp-btn, .boss-btn {
  width: 100%;
  border: none;
  border-radius: 12px;
  padding: 12px 16px;
  font-size: 14px;
  font-weight: 700;
  font-family: inherit;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  transition: all 0.2s ease;
  outline: none;
  line-height: 1.2;
  letter-spacing: 0.01em;
  text-transform: none;
  min-height: 0;
  height: auto;
  margin: 0;
}
.bhp-btn svg, .boss-btn svg {
  width: 16px;
  height: 16px;
  flex-shrink: 0;
}
.bhp-btn-primary, .boss-btn.bhp-btn-primary {
  color: #fff;
  background: linear-gradient(135deg, var(--primary-color) 0%, var(--bhp-primary-2) 100%);
  box-shadow: 0 10px 22px -8px rgba(var(--primary-rgb), 0.65);
}
.bhp-btn-primary:hover, .boss-btn.bhp-btn-primary:hover {
  transform: translateY(-1px);
  box-shadow: 0 14px 28px -8px rgba(var(--primary-rgb), 0.75);
  filter: brightness(1.04);
}
.bhp-btn-primary:active, .boss-btn.bhp-btn-primary:active {
  transform: translateY(0);
  filter: brightness(0.98);
}
.boss-btn.is-running, .bhp-btn.is-running {
  background: linear-gradient(135deg, #ef4444 0%, #f97316 100%) !important;
  box-shadow: 0 10px 22px -8px rgba(239, 68, 68, 0.55) !important;
}
.bhp-btn-ghost {
  background: #fff;
  color: var(--bhp-text-2);
  border: 1px solid var(--bhp-border);
}
.bhp-btn-ghost:hover {
  background: var(--bhp-surface-2);
  color: var(--bhp-text);
}
.bhp-btn-soft {
  background: rgba(var(--primary-rgb), 0.08);
  color: var(--primary-color);
  border: 1px solid rgba(var(--primary-rgb), 0.18);
}
.bhp-btn-soft:hover {
  background: rgba(var(--primary-rgb), 0.14);
}
.bhp-btn-sm {
  width: auto;
  padding: 8px 12px;
  font-size: 12px;
  border-radius: 9px;
}
.bhp-btn:disabled, .boss-btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
  transform: none !important;
  filter: none !important;
}
.bhp-btn-icon-danger, .bhp-btn-danger-soft {
  border: 1px solid #fecaca;
  background: #fef2f2;
  color: #dc2626;
  border-radius: 9px;
  padding: 6px 10px;
  font-size: 12px;
  font-weight: 700;
  cursor: pointer;
  transition: all 0.18s ease;
  white-space: nowrap;
  font-family: inherit;
  line-height: 1.2;
  width: auto;
}
.bhp-btn-icon-danger:hover, .bhp-btn-danger-soft:hover {
  background: #fee2e2;
  border-color: #fca5a5;
}

/* ============ 仪表盘 ============ */
.bhp-stats {
  background: #fff;
  border: 1px solid var(--bhp-border);
  border-radius: 16px;
  padding: 13px;
  margin-bottom: 12px;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.03);
}
.bhp-stats-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 10px;
}
.bhp-stats-title {
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.08em;
  color: var(--bhp-text-2);
  text-transform: uppercase;
}
.bhp-link-btn {
  border: none;
  background: transparent;
  color: var(--primary-color);
  cursor: pointer;
  font-size: 11px;
  font-weight: 700;
  padding: 3px 7px;
  border-radius: 6px;
  transition: background 0.18s ease;
  font-family: inherit;
}
.bhp-link-btn:hover {
  background: rgba(var(--primary-rgb), 0.08);
}
.bhp-stats-grid {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 6px;
}
.bhp-stat {
  position: relative;
  overflow: hidden;
  border-radius: 11px;
  padding: 10px 2px 8px;
  text-align: center;
  background: var(--bhp-surface-2);
  border: 1px solid #eef2f7;
}
.bhp-stat::before {
  content: "";
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 3px;
  background: var(--stat-color, #64748b);
  opacity: 0.9;
}
.bhp-stat.scanned { --stat-color: #64748b; }
.bhp-stat.matched { --stat-color: #3b82f6; }
.bhp-stat.success { --stat-color: #16a34a; }
.bhp-stat.skipped { --stat-color: #f59e0b; }
.bhp-stat.failed { --stat-color: #ef4444; }
.bhp-stat-value {
  font-size: 17px;
  font-weight: 800;
  line-height: 1.15;
  color: var(--stat-color, #64748b);
  font-variant-numeric: tabular-nums;
}
.bhp-stat-label {
  margin-top: 3px;
  font-size: 10px;
  font-weight: 700;
  color: var(--bhp-text-3);
}
.bhp-stats-meta {
  margin-top: 10px;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.bhp-stats-meta > div {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 11px;
  color: var(--bhp-text-3);
  line-height: 1.4;
}
#daily-apply-info::before, #api-cache-info::before {
  content: "";
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex-shrink: 0;
  background: #22c55e;
  box-shadow: 0 0 0 3px rgba(34, 197, 94, 0.12);
}
#api-cache-info::before {
  background: #3b82f6;
  box-shadow: 0 0 0 3px rgba(59, 130, 246, 0.12);
}
#daily-apply-info.is-limit::before {
  background: #ef4444;
  box-shadow: 0 0 0 3px rgba(239, 68, 68, 0.12);
}
.bhp-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #22c55e;
  flex-shrink: 0;
  box-shadow: 0 0 0 3px rgba(34, 197, 94, 0.12);
}
.bhp-dot.is-blue {
  background: #3b82f6;
  box-shadow: 0 0 0 3px rgba(59, 130, 246, 0.12);
}
#daily-apply-info.is-limit {
  color: #dc2626;
  font-weight: 700;
}

/* ============ 日志 ============ */
#pro-log {
  background: #fff;
  border: 1px solid var(--bhp-border);
  border-radius: 16px;
  padding: 10px 10px;
  margin-bottom: 12px;
  overflow-y: auto;
  font-size: 12px;
  line-height: 1.6;
  color: var(--bhp-text-2);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, "PingFang SC", monospace;
  scrollbar-width: thin;
  scrollbar-color: #cbd5e1 transparent;
  user-select: text;
  transition: all 0.25s ease;
  box-shadow: inset 0 1px 2px rgba(15, 23, 42, 0.03);
}
#pro-log.boss-joblist-log { height: 214px; }
#pro-log.boss-chat-log { height: 262px; }
#pro-log .log-item {
  padding: 4px 8px 4px 10px;
  margin-bottom: 3px;
  border-left: 2px solid transparent;
  border-radius: 6px;
  word-break: break-word;
  font-size: 12px;
  line-height: 1.55;
}
#pro-log .log-item:hover {
  background: var(--bhp-surface-2);
}
#pro-log .log-item.is-success {
  color: #15803d;
  border-left-color: #22c55e;
  background: #f0fdf4;
}
#pro-log .log-item.is-error {
  color: #b91c1c;
  border-left-color: #ef4444;
  background: #fef2f2;
}
#pro-log .log-item.is-skip {
  color: #b45309;
  border-left-color: #f59e0b;
  background: #fffbeb;
}
#pro-log .log-item.is-active {
  color: #1d4ed8;
  border-left-color: #3b82f6;
  background: #eff6ff;
}
#pro-log.is-comments {
  padding: 0;
  display: flex;
  flex-direction: column;
  font-family: var(--bhp-font);
  font-size: 13px;
  color: var(--bhp-text);
  overflow: hidden;
  height: 262px;
}

/* ============ 评论 / 空状态 ============ */
.bhp-comments {
  flex: 1;
  overflow-y: auto;
  padding: 12px;
  scrollbar-width: thin;
  scrollbar-color: #cbd5e1 transparent;
}
.bhp-comment-empty {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  padding: 18px;
  gap: 6px;
}
.bhp-comment-empty-icon {
  width: 48px;
  height: 48px;
  border-radius: 15px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--primary-color);
  background: rgba(var(--primary-rgb), 0.08);
  margin-bottom: 4px;
}
.bhp-comment-empty-icon svg {
  width: 24px;
  height: 24px;
}
.bhp-comment-empty-title {
  font-size: 14px;
  font-weight: 800;
  color: var(--bhp-text);
}
.bhp-comment-empty-desc {
  font-size: 12px;
  color: var(--bhp-text-3);
  line-height: 1.55;
  margin-bottom: 4px;
}
.bhp-comments-loading {
  padding: 26px 12px;
  text-align: center;
  color: var(--bhp-text-3);
  font-size: 12px;
}
.bhp-comments-company {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  font-weight: 800;
  color: var(--bhp-text);
  padding: 0 2px 10px;
  border-bottom: 1px solid var(--bhp-border);
  margin-bottom: 10px;
}
.bhp-comments-company::before {
  content: "";
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--primary-color);
  flex-shrink: 0;
}
.bhp-comment-card {
  background: var(--bhp-surface-2);
  border: 1px solid var(--bhp-border);
  border-radius: 12px;
  padding: 11px 12px;
  margin-bottom: 8px;
  transition: border-color 0.18s ease;
}
.bhp-comment-card:hover {
  border-color: #cbd5e1;
}
.bhp-comment-text {
  font-size: 12px;
  line-height: 1.7;
  color: var(--bhp-text-2);
  margin-bottom: 8px;
  word-break: break-word;
}
.bhp-comment-meta {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  font-size: 10px;
  color: var(--bhp-text-3);
}
.bhp-comment-meta .who {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-weight: 700;
  color: var(--bhp-text-2);
}
.bhp-comment-meta .avatar {
  width: 18px;
  height: 18px;
  border-radius: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 9px;
  font-weight: 800;
  color: var(--primary-color);
  background: rgba(var(--primary-rgb), 0.12);
}
.bhp-comments-empty {
  text-align: center;
  padding: 20px 10px;
  color: var(--bhp-text-3);
  font-size: 12px;
  line-height: 1.6;
}
.bhp-comment-form {
  flex-shrink: 0;
  padding: 10px 12px;
  background: var(--bhp-surface-2);
  border-top: 1px solid var(--bhp-border);
  display: flex;
  gap: 8px;
  align-items: center;
}
.bhp-comment-input {
  flex: 1;
  min-width: 0;
  padding: 9px 11px;
  border: 1px solid var(--bhp-border);
  border-radius: 10px;
  font-size: 12px;
  font-family: inherit;
  background: #fff;
  color: var(--bhp-text);
  outline: none;
  transition: border-color 0.18s, box-shadow 0.18s;
}
.bhp-comment-input:focus {
  border-color: var(--primary-color);
  box-shadow: 0 0 0 3px rgba(var(--primary-rgb), 0.12);
}
.bhp-comment-submit {
  padding: 9px 14px;
  background: var(--primary-color);
  color: #fff;
  border: none;
  border-radius: 10px;
  font-size: 12px;
  font-weight: 700;
  cursor: pointer;
  white-space: nowrap;
  transition: all 0.18s;
  font-family: inherit;
}
.bhp-comment-submit:hover {
  filter: brightness(1.05);
}
.bhp-comment-submit:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

/* ============ 页脚 / 迷你图标 ============ */
.bhp-footer {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding-top: 10px;
  border-top: 1px solid var(--bhp-border);
  font-size: 11px;
  color: var(--bhp-text-3);
  letter-spacing: 0.01em;
}
.bhp-footer .bhp-dot {
  width: 5px;
  height: 5px;
  box-shadow: none;
}
.bhp-mini-icon {
  width: 48px;
  height: 48px;
  position: fixed;
  right: 28px;
  bottom: 28px;
  display: none;
  align-items: center;
  justify-content: center;
  border-radius: 16px;
  background: linear-gradient(135deg, var(--primary-color), var(--bhp-primary-2));
  color: #fff;
  cursor: pointer;
  z-index: 2147483000;
  box-shadow: 0 12px 26px -8px rgba(var(--primary-rgb), 0.65);
  transition: transform 0.2s ease, box-shadow 0.2s ease;
  border: 1px solid rgba(255, 255, 255, 0.25);
}
.bhp-mini-icon svg {
  width: 24px;
  height: 24px;
  display: block;
}
.bhp-mini-icon:hover {
  transform: translateY(-2px) scale(1.04);
  box-shadow: 0 16px 32px -8px rgba(var(--primary-rgb), 0.7);
}

/* ============ 通用弹窗 ============ */
.bhp-modal-backdrop {
  position: fixed;
  inset: 0;
  background: rgba(15, 23, 42, 0.46);
  backdrop-filter: blur(4px);
  z-index: 2147483500;
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.2s ease;
}
.bhp-modal-backdrop.active {
  opacity: 1;
  pointer-events: auto;
}
.bhp-modal {
  position: fixed;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -48%) scale(0.97);
  opacity: 0;
  z-index: 2147483600;
  display: none;
  flex-direction: column;
  background: #fff;
  border-radius: 20px;
  box-shadow: var(--bhp-shadow);
  font-family: var(--bhp-font);
  color: var(--bhp-text);
  overflow: hidden;
  transition: opacity 0.22s ease, transform 0.22s ease;
  line-height: 1.45;
  border: 1px solid rgba(255, 255, 255, 0.6);
}
.bhp-modal.active {
  opacity: 1;
  transform: translate(-50%, -50%) scale(1);
}
#boss-settings-dialog {
  width: min(560px, calc(100vw - 28px));
  height: min(82vh, 728px);
}
#boss-activation-dialog {
  width: min(420px, calc(100vw - 28px));
}
.bhp-modal-header {
  padding: 20px 22px 18px;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  background: linear-gradient(135deg, #0f172a 0%, #1e293b 52%, #1e3a8a 100%);
  color: #fff;
  position: relative;
  overflow: hidden;
  flex-shrink: 0;
}
.bhp-modal-header::after {
  content: "";
  position: absolute;
  width: 180px;
  height: 180px;
  border-radius: 50%;
  right: -50px;
  top: -100px;
  background: rgba(255, 255, 255, 0.06);
  pointer-events: none;
}
.bhp-modal-header h2 {
  margin: 0;
  font-size: 17px;
  font-weight: 800;
  letter-spacing: 0.01em;
  color: #fff;
  line-height: 1.3;
}
.bhp-modal-header p {
  margin: 4px 0 0;
  font-size: 12px;
  color: rgba(255, 255, 255, 0.65);
  line-height: 1.5;
}
.bhp-modal-close {
  position: relative;
  z-index: 1;
  width: 30px;
  height: 30px;
  flex-shrink: 0;
  border-radius: 9px;
  border: none;
  background: rgba(255, 255, 255, 0.12);
  color: #fff;
  cursor: pointer;
  font-size: 14px;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: all 0.2s ease;
  padding: 0;
}
.bhp-modal-close:hover {
  background: rgba(255, 255, 255, 0.24);
  transform: rotate(90deg);
}
.bhp-modal-body {
  flex: 1;
  overflow-y: auto;
  padding: 18px 20px 6px;
  background: #f8fafc;
  scrollbar-width: thin;
  scrollbar-color: #cbd5e1 transparent;
}
.bhp-modal-footer {
  padding: 14px 20px;
  border-top: 1px solid var(--bhp-border);
  background: #fff;
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  flex-shrink: 0;
}
.bhp-modal-footer .bhp-btn {
  width: auto;
  min-width: 96px;
  padding: 10px 18px;
  font-size: 13px;
}
.bhp-tabs {
  display: flex;
  gap: 4px;
  padding: 4px;
  background: #e8edf5;
  border-radius: 12px;
  margin-bottom: 16px;
}
.settings-tab {
  flex: 1;
  border: none;
  background: transparent;
  padding: 9px 14px;
  border-radius: 9px;
  font-size: 13px;
  font-weight: 700;
  color: var(--bhp-text-2);
  cursor: pointer;
  transition: all 0.18s ease;
  font-family: inherit;
  outline: none;
}
.settings-tab:hover {
  color: var(--bhp-text);
}
.settings-tab.active {
  background: #fff;
  color: var(--primary-color);
  box-shadow: 0 1px 4px rgba(15, 23, 42, 0.12);
}
.bhp-tab-panel {
  animation: bhp-fade-in 0.25s ease;
}
.setting-item {
  background: #fff;
  border: 1px solid var(--bhp-border);
  border-radius: 14px;
  padding: 14px 16px;
  margin-bottom: 12px;
  transition: border-color 0.18s ease, box-shadow 0.18s ease;
  display: flex;
  flex-direction: column;
  cursor: default;
}
.setting-item:hover {
  border-color: #cbd5e1;
  box-shadow: 0 6px 18px -12px rgba(15, 23, 42, 0.25);
}
.setting-item-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 14px;
  width: 100%;
}
.setting-item-text {
  flex: 1;
  min-width: 0;
}
.setting-item-title {
  margin: 0 0 4px;
  font-size: 14px;
  font-weight: 700;
  color: var(--bhp-text);
  line-height: 1.35;
}
.setting-item-desc {
  margin: 0;
  font-size: 12px;
  line-height: 1.55;
  color: var(--bhp-text-3);
}
.setting-item > .bhp-textarea,
.setting-item > .bhp-input,
.setting-item > div:not(.setting-item-head) {
  margin-top: 12px;
}

/* 开关 */
.toggle-container {
  display: flex;
  align-items: center;
  flex-shrink: 0;
}
.toggle-switch {
  position: relative;
  width: 46px;
  height: 26px;
  border-radius: 999px;
  background: #cbd5e1;
  cursor: pointer;
  transition: background 0.2s ease;
  flex-shrink: 0;
}
.toggle-switch.is-on {
  background: var(--primary-color);
  box-shadow: 0 4px 10px -4px rgba(var(--primary-rgb), 0.6);
}
.toggle-switch.is-disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.toggle-switch input {
  display: none;
}
.toggle-slider {
  position: absolute;
  top: 3px;
  left: 3px;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: #fff;
  box-shadow: 0 1px 4px rgba(15, 23, 42, 0.25);
  transition: transform 0.2s cubic-bezier(0.3, 0.8, 0.3, 1.2);
  pointer-events: none;
}
.toggle-switch.is-on .toggle-slider {
  transform: translateX(20px);
}

/* AI 配置 */
.bhp-ai-config {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-top: 12px;
}
.bhp-ai-config.is-locked {
  opacity: 0.6;
}
.bhp-ai-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 10px;
}
.bhp-ai-grid .bhp-field.is-full {
  grid-column: 1 / -1;
}
.bhp-ai-test-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
#ai-test-status {
  font-size: 12px;
  line-height: 1.45;
  color: var(--bhp-text-3);
  word-break: break-word;
  flex: 1;
  min-width: 120px;
}
#ai-test-status.is-success {
  color: #16a34a;
}
#ai-test-status.is-error {
  color: #dc2626;
}

/* 自我介绍列表 */
.bhp-greetings {
  width: 100%;
  margin-top: 12px;
}
.bhp-greetings-list {
  max-height: 210px;
  overflow-y: auto;
  border: 1px solid var(--bhp-border);
  border-radius: 12px;
  padding: 8px;
  background: var(--bhp-surface-2);
  margin-bottom: 10px;
  display: flex;
  flex-direction: column;
  gap: 7px;
  scrollbar-width: thin;
  scrollbar-color: #cbd5e1 transparent;
}
.bhp-greetings-empty {
  color: var(--bhp-text-3);
  text-align: center;
  padding: 18px 10px;
  font-size: 12px;
}
.bhp-greeting-item {
  display: flex;
  align-items: center;
  gap: 8px;
  background: #fff;
  border: 1px solid var(--bhp-border);
  border-radius: 10px;
  padding: 7px 8px;
}
.bhp-greeting-index {
  color: var(--bhp-text-3);
  font-size: 11px;
  font-weight: 700;
  min-width: 16px;
  text-align: center;
  flex-shrink: 0;
}
.bhp-greeting-input {
  flex: 1;
  min-width: 0;
  padding: 7px 9px !important;
  font-size: 12px !important;
  border-radius: 8px !important;
  background: #fff !important;
}

/* 图片简历 */
.bhp-file-box {
  display: flex;
  flex-direction: column;
  gap: 10px;
  width: 100%;
  margin-top: 12px;
}
.bhp-file-info {
  font-size: 12px;
  color: var(--bhp-text-3);
}
.bhp-resume-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 10px;
  border-radius: 10px;
  background: var(--bhp-surface-2);
  border: 1px solid var(--bhp-border);
  font-size: 12px;
}
.bhp-resume-name {
  flex: 1;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--bhp-text-2);
}
.bhp-file-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 100%;
}
.bhp-file-list:empty {
  display: none;
}
.bhp-delay-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 12px;
  width: 100%;
}
.bhp-delay-row .bhp-input {
  flex: 1;
  min-width: 0;
  text-align: center;
}
.bhp-delay-sep,
.bhp-delay-unit {
  color: var(--bhp-text-3);
  font-size: 12px;
  font-weight: 700;
  flex-shrink: 0;
}

/* 招聘者状态多选 */
#recruiter-status-select {
  position: relative;
  width: 100%;
  margin-top: 12px;
}
#recruiter-status-select .select-header {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  min-height: 42px;
  border-radius: 10px;
  border: 1px solid var(--bhp-border);
  background: #fff;
  cursor: pointer;
  transition: all 0.18s ease;
}
#recruiter-status-select .select-header:hover {
  border-color: var(--primary-color);
  box-shadow: 0 0 0 3px rgba(var(--primary-rgb), 0.1);
}
#recruiter-status-select .select-value {
  flex: 1;
  min-width: 0;
  text-align: left;
  font-size: 13px;
  color: var(--bhp-text);
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
#recruiter-status-select .select-clear {
  border: none;
  background: transparent;
  color: var(--bhp-text-3);
  cursor: pointer;
  font-size: 16px;
  line-height: 1;
  padding: 2px 5px;
  border-radius: 6px;
  display: none;
  transition: all 0.18s;
}
#recruiter-status-select .select-clear:hover {
  color: #dc2626;
  background: #fef2f2;
}
#recruiter-status-select .select-icon {
  color: var(--bhp-text-3);
  font-size: 10px;
  transition: transform 0.2s ease;
  margin-left: 2px;
}
#recruiter-status-select.open .select-icon {
  transform: rotate(180deg);
}
#recruiter-status-select .select-options {
  position: absolute;
  top: calc(100% + 6px);
  left: 0;
  right: 0;
  max-height: 244px;
  overflow-y: auto;
  border-radius: 12px;
  border: 1px solid var(--bhp-border);
  background: #fff;
  z-index: 130;
  box-shadow: 0 18px 42px -14px rgba(15, 23, 42, 0.3);
  display: none;
  padding: 6px;
  scrollbar-width: thin;
  scrollbar-color: #cbd5e1 transparent;
}
#recruiter-status-select.open .select-options {
  display: block;
  animation: bhp-fade-in 0.16s ease;
}
#recruiter-status-select .select-option {
  padding: 9px 10px;
  border-radius: 8px;
  cursor: pointer;
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  color: var(--bhp-text-2);
  transition: background 0.15s ease;
}
#recruiter-status-select .select-option:hover {
  background: var(--bhp-surface-2);
}
#recruiter-status-select .select-option.selected {
  background: rgba(var(--primary-rgb), 0.08);
  color: var(--primary-color);
  font-weight: 700;
}
#recruiter-status-select .check-icon {
  color: var(--primary-color);
  font-weight: 800;
  display: none;
}

/* ============ 激活弹窗 ============ */
.bhp-activation-body {
  padding: 24px 24px 22px;
  text-align: center;
  background: #fff;
}
.bhp-vip-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 5px 11px;
  border-radius: 999px;
  background: linear-gradient(135deg, #fef3c7, #fde68a);
  color: #92400e;
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.05em;
}
.bhp-vip-title {
  margin: 12px 0 16px;
  font-size: 18px;
  font-weight: 800;
  color: var(--bhp-text);
  letter-spacing: -0.01em;
  line-height: 1.3;
}
.bhp-plan-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
  margin-bottom: 18px;
  padding-top: 8px;
}
.bhp-plan-card {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 16px 10px 12px;
  border-radius: 15px;
  border: 1px solid var(--bhp-border);
  background: var(--bhp-surface-2);
  text-align: center;
}
.bhp-plan-card.is-featured {
  border-color: rgba(var(--primary-rgb), 0.45);
  background: linear-gradient(180deg, #eff6ff 0%, #ffffff 100%);
  box-shadow: 0 12px 26px -16px rgba(var(--primary-rgb), 0.55);
}
.bhp-plan-tag {
  position: absolute;
  top: -10px;
  left: 50%;
  transform: translateX(-50%);
  padding: 2px 9px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 800;
  white-space: nowrap;
  background: #e2e8f0;
  color: var(--bhp-text-2);
}
.bhp-plan-card.is-featured .bhp-plan-tag {
  background: linear-gradient(135deg, var(--primary-color), var(--bhp-primary-2));
  color: #fff;
}
.bhp-plan-name {
  font-size: 13px;
  font-weight: 800;
  color: var(--bhp-text);
}
.bhp-plan-price {
  margin-top: 5px;
  font-size: 26px;
  font-weight: 800;
  color: var(--bhp-text);
  letter-spacing: -0.02em;
  line-height: 1.2;
}
.bhp-plan-price span {
  margin-left: 3px;
  font-size: 11px;
  font-weight: 600;
  color: var(--bhp-text-3);
  letter-spacing: 0;
}
.bhp-plan-note {
  margin: 6px 0 10px;
  min-height: 31px;
  font-size: 11px;
  line-height: 1.45;
  color: var(--bhp-text-3);
}
.bhp-plan-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  padding: 8px 10px;
  border-radius: 9px;
  border: 1px solid transparent;
  font-size: 12px;
  font-weight: 800;
  text-decoration: none;
  transition: all 0.18s ease;
  box-sizing: border-box;
}
.bhp-plan-btn-soft {
  background: #fff;
  color: var(--primary-color);
  border-color: rgba(var(--primary-rgb), 0.25);
}
.bhp-plan-btn-soft:hover {
  background: rgba(var(--primary-rgb), 0.08);
}
.bhp-plan-btn-primary {
  background: linear-gradient(135deg, var(--primary-color), var(--bhp-primary-2));
  color: #fff;
  box-shadow: 0 8px 18px -8px rgba(var(--primary-rgb), 0.65);
}
.bhp-plan-btn-primary:hover {
  filter: brightness(1.05);
  transform: translateY(-1px);
}
.bhp-activation-divider {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 2px 0 12px;
  color: var(--bhp-text-3);
  font-size: 11px;
  font-weight: 700;
}
.bhp-activation-divider::before,
.bhp-activation-divider::after {
  content: "";
  flex: 1;
  height: 1px;
  background: var(--bhp-border);
}
@media (max-width: 380px) {
  .bhp-plan-grid {
    grid-template-columns: 1fr;
  }
}
.bhp-activation-field {
  text-align: left;
  margin-bottom: 14px;
}
#activation-code-input {
  width: 100%;
  padding: 12px 14px;
  border-radius: 11px;
  border: 1px solid var(--bhp-border);
  background: var(--bhp-surface-2);
  font-size: 13px;
  letter-spacing: 0.06em;
  text-align: center;
  text-transform: none;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
#activation-code-input:focus {
  border-color: var(--primary-color);
  background: #fff;
  box-shadow: 0 0 0 3px rgba(var(--primary-rgb), 0.12);
}
#activation-status {
  min-height: 18px;
  margin-top: 7px;
  font-size: 12px;
  color: var(--bhp-text-3);
  text-align: left;
  line-height: 1.4;
}
#activation-status.is-error { color: #dc2626; }
#activation-status.is-success { color: #16a34a; }
#activate-btn {
  width: 100%;
  margin-top: 2px;
}
.bhp-vip-link-row {
  margin-top: 15px;
  font-size: 12px;
  color: var(--bhp-text-3);
}
.bhp-vip-link {
  color: var(--primary-color);
  font-weight: 800;
  text-decoration: none;
  margin-left: 2px;
}
.bhp-vip-link:hover {
  text-decoration: underline;
}

/* ============ 欢迎弹窗 ============ */
#letter-overlay.bhp-welcome-overlay {
  position: fixed;
  inset: 0;
  z-index: 2147483400;
  padding: 20px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(15, 23, 42, 0.62);
  backdrop-filter: blur(6px);
  animation: bhp-fade-in 0.25s ease;
  font-family: var(--bhp-font);
  color: var(--bhp-text);
}
.bhp-welcome {
  width: min(560px, 100%);
  max-height: 88vh;
  overflow-y: auto;
  background: #fff;
  border-radius: 24px;
  box-shadow: 0 32px 80px -20px rgba(2, 6, 23, 0.55);
  animation: bhp-pop-in 0.35s cubic-bezier(0.2, 0.8, 0.2, 1);
  scrollbar-width: thin;
  scrollbar-color: #cbd5e1 transparent;
}
.bhp-welcome-hero {
  position: relative;
  overflow: hidden;
  padding: 28px 28px 24px;
  border-radius: 24px 24px 0 0;
  background: linear-gradient(135deg, #0f172a 0%, #1d4ed8 58%, #4f46e5 100%);
  color: #fff;
}
.bhp-welcome-hero::after {
  content: "";
  position: absolute;
  width: 240px;
  height: 240px;
  border-radius: 50%;
  right: -70px;
  top: -110px;
  background: rgba(255, 255, 255, 0.08);
  pointer-events: none;
}
.bhp-welcome-hero::before {
  content: "";
  position: absolute;
  width: 140px;
  height: 140px;
  border-radius: 50%;
  left: -50px;
  bottom: -80px;
  background: rgba(255, 255, 255, 0.05);
  pointer-events: none;
}
.bhp-welcome-logo {
  position: relative;
  z-index: 1;
  width: 46px;
  height: 46px;
  border-radius: 14px;
  display: flex;
  align-items: center;
  justify-content: center;
  margin-bottom: 14px;
  color: #fff;
  background: rgba(255, 255, 255, 0.14);
  border: 1px solid rgba(255, 255, 255, 0.22);
  box-shadow: 0 10px 24px -10px rgba(0, 0, 0, 0.35);
}
.bhp-welcome-logo svg {
  width: 26px;
  height: 26px;
  display: block;
}
.bhp-welcome-badge {
  position: relative;
  z-index: 1;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 5px 10px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.14);
  border: 1px solid rgba(255, 255, 255, 0.16);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.04em;
  color: rgba(255, 255, 255, 0.9);
}
.bhp-welcome-hero h2 {
  position: relative;
  z-index: 1;
  margin: 14px 0 7px;
  font-size: 24px;
  font-weight: 800;
  letter-spacing: -0.02em;
  line-height: 1.25;
  color: #fff;
}
.bhp-welcome-hero p {
  position: relative;
  z-index: 1;
  margin: 0;
  max-width: 420px;
  font-size: 13px;
  line-height: 1.65;
  color: rgba(255, 255, 255, 0.75);
}
.bhp-welcome-body {
  padding: 22px 28px 6px;
}
.bhp-welcome-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}
.bhp-welcome-feature {
  padding: 13px;
  border-radius: 14px;
  background: var(--bhp-surface-2);
  border: 1px solid var(--bhp-border);
}
.bhp-welcome-feature .ico {
  width: 32px;
  height: 32px;
  border-radius: 10px;
  display: flex;
  align-items: center;
  justify-content: center;
  margin-bottom: 9px;
  color: var(--primary-color);
  background: rgba(var(--primary-rgb), 0.09);
  font-size: 15px;
  font-weight: 800;
}
.bhp-welcome-feature h4 {
  margin: 0 0 4px;
  font-size: 13px;
  font-weight: 800;
  color: var(--bhp-text);
  line-height: 1.35;
}
.bhp-welcome-feature p {
  margin: 0;
  font-size: 11px;
  line-height: 1.55;
  color: var(--bhp-text-3);
}
.bhp-welcome-tip {
  margin-top: 14px;
  padding: 11px 13px;
  border-radius: 12px;
  background: #fffbeb;
  border: 1px solid #fde68a;
  color: #92400e;
  font-size: 12px;
  line-height: 1.6;
}
.bhp-welcome-footer {
  padding: 16px 28px 24px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.bhp-welcome-footer .bhp-btn {
  width: auto;
  padding: 11px 24px;
}
.bhp-welcome-footer-note {
  font-size: 11px;
  color: var(--bhp-text-3);
}
.bhp-welcome-overlay.is-closing {
  animation: bhp-fade-out 0.28s ease forwards;
}
.bhp-welcome-overlay.is-closing .bhp-welcome {
  animation: bhp-scale-out 0.28s ease forwards;
}

/* ============ 新手引导 ============ */
#guide-overlay.bhp-guide-overlay {
  position: fixed;
  inset: 0;
  z-index: 2147483200;
  pointer-events: none;
  opacity: 0;
  background: rgba(15, 23, 42, 0.45);
  backdrop-filter: blur(2px);
  transition: opacity 0.3s ease;
}
#guide-tooltip.bhp-guide-tooltip {
  position: fixed;
  z-index: 2147483300;
  width: 330px;
  max-width: calc(100vw - 20px);
  overflow: hidden;
  border-radius: 18px;
  border: 1px solid var(--bhp-border);
  background: #fff;
  box-shadow: var(--bhp-shadow);
  font-family: var(--bhp-font);
  color: var(--bhp-text);
  opacity: 0;
  transform: translateY(10px);
  transition: opacity 0.3s ease, transform 0.3s ease;
}
.bhp-guide-head {
  padding: 16px 18px;
  background: linear-gradient(135deg, var(--primary-color), var(--bhp-primary-2));
  color: #fff;
}
.bhp-guide-title {
  font-size: 15px;
  font-weight: 800;
  line-height: 1.35;
}
.bhp-guide-step {
  margin-top: 2px;
  font-size: 11px;
  opacity: 0.78;
  font-weight: 600;
}
.bhp-guide-body {
  padding: 18px;
  font-size: 13px;
  line-height: 1.75;
  color: var(--bhp-text-2);
  white-space: pre-wrap;
}
.bhp-guide-body .highlight {
  color: var(--primary-color);
  font-weight: 800;
}
.bhp-guide-body .warning {
  color: #dc2626;
  font-weight: 800;
}
.bhp-guide-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 16px;
  border-top: 1px solid var(--bhp-border);
  background: var(--bhp-surface-2);
}
.bhp-guide-btn {
  padding: 8px 16px;
  border-radius: 9px;
  border: 1px solid var(--bhp-border);
  background: #fff;
  color: var(--bhp-text-2);
  font-size: 13px;
  font-weight: 700;
  cursor: pointer;
  transition: all 0.18s ease;
  font-family: inherit;
  width: auto;
}
.bhp-guide-btn:hover {
  background: #f1f5f9;
}
.bhp-guide-btn-primary {
  border-color: var(--primary-color);
  background: var(--primary-color);
  color: #fff;
  box-shadow: 0 6px 14px -6px rgba(var(--primary-rgb), 0.6);
}
.bhp-guide-btn-primary:hover {
  background: var(--primary-color);
  filter: brightness(1.05);
}
.guide-highlight {
  position: fixed;
  z-index: 2147483100;
  border-radius: 8px;
  opacity: 0.22;
  pointer-events: none;
  animation: bhp-guide-pulse 2s infinite;
}

/* ============ Toast ============ */
.bhp-toast-stack {
  position: fixed;
  top: 20px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 2147483647;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  pointer-events: none;
  font-family: var(--bhp-font);
}
.bhp-toast {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  max-width: min(440px, 90vw);
  padding: 10px 16px;
  border-radius: 12px;
  background: #0f172a;
  color: #fff;
  font-size: 13px;
  font-weight: 700;
  line-height: 1.45;
  box-shadow: 0 16px 36px -10px rgba(15, 23, 42, 0.45);
  opacity: 0;
  transform: translateY(-8px) scale(0.98);
  transition: all 0.22s ease;
}
.bhp-toast.show {
  opacity: 1;
  transform: translateY(0) scale(1);
}
.bhp-toast-success { background: linear-gradient(135deg, #16a34a, #22c55e); }
.bhp-toast-error { background: linear-gradient(135deg, #dc2626, #ef4444); }
.bhp-toast-info { background: linear-gradient(135deg, #2563eb, #4f46e5); }
.bhp-toast-icon {
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.2);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  font-weight: 800;
  flex-shrink: 0;
}

@keyframes bhp-fade-in {
  from { opacity: 0; }
  to { opacity: 1; }
}
@keyframes bhp-fade-out {
  from { opacity: 1; }
  to { opacity: 0; }
}
@keyframes bhp-pop-in {
  from { opacity: 0; transform: translateY(16px) scale(0.97); }
  to { opacity: 1; transform: translateY(0) scale(1); }
}
@keyframes bhp-scale-out {
  from { opacity: 1; transform: scale(1); }
  to { opacity: 0; transform: scale(0.94); }
}
@keyframes bhp-guide-pulse {
  0% { box-shadow: 0 0 0 0 rgba(37, 99, 235, 0.45); }
  70% { box-shadow: 0 0 0 10px rgba(37, 99, 235, 0); }
  100% { box-shadow: 0 0 0 0 rgba(37, 99, 235, 0); }
}

/* ============ 简历中心 ============ */
.bhp-resume-center {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-top: 12px;
}
.bhp-resume-toolbar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.bhp-resume-file-info {
  font-size: 12px;
  color: var(--bhp-text-3);
  flex: 1;
  min-width: 150px;
  line-height: 1.5;
}
.bhp-resume-library {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.bhp-resume-empty {
  font-size: 12px;
  color: var(--bhp-text-3);
  padding: 10px;
  border: 1px dashed var(--bhp-border);
  border-radius: 10px;
  text-align: center;
  background: var(--bhp-surface-2);
}
.bhp-resume-card {
  border: 1px solid var(--bhp-border);
  border-radius: 11px;
  padding: 9px 10px;
  background: #fff;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.bhp-resume-card.is-selected {
  border-color: rgba(var(--primary-rgb), 0.45);
  box-shadow: 0 0 0 2px rgba(var(--primary-rgb), 0.08);
}
.bhp-resume-card-head {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.bhp-resume-card-name {
  font-size: 13px;
  font-weight: 600;
  color: var(--bhp-text);
  word-break: break-all;
  flex: 1;
  min-width: 100px;
}
.bhp-resume-badge {
  font-size: 10px;
  padding: 2px 6px;
  border-radius: 999px;
  background: var(--bhp-surface-2);
  color: var(--bhp-text-2);
  border: 1px solid var(--bhp-border);
  white-space: nowrap;
}
.bhp-resume-badge.is-ai {
  background: #ecfdf5;
  color: #047857;
  border-color: #a7f3d0;
}
.bhp-resume-badge.is-default {
  background: #eff6ff;
  color: #1d4ed8;
  border-color: #bfdbfe;
}
.bhp-resume-badge.is-warn {
  background: #fff7ed;
  color: #c2410c;
  border-color: #fed7aa;
}
.bhp-resume-card-meta {
  font-size: 11px;
  color: var(--bhp-text-3);
}
.bhp-resume-card-actions {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
.bhp-resume-card-actions .bhp-btn {
  padding: 4px 9px;
  font-size: 11px;
  border-radius: 8px;
}
.bhp-resume-analysis {
  border: 1px solid var(--bhp-border);
  background: var(--bhp-surface-2);
  border-radius: 11px;
  padding: 10px 11px;
  font-size: 12px;
  color: var(--bhp-text-2);
  line-height: 1.6;
  display: none;
}
.bhp-resume-analysis.is-visible {
  display: block;
}
.bhp-resume-analysis-title {
  font-weight: 700;
  color: var(--bhp-text);
  font-size: 12.5px;
  margin-bottom: 6px;
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.bhp-resume-profile-row {
  margin-top: 5px;
}
.bhp-resume-profile-label {
  font-weight: 600;
  color: var(--bhp-text);
}
.bhp-resume-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin-top: 4px;
}
.bhp-chip {
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 999px;
  background: #eef2ff;
  color: #3730a3;
  border: 1px solid #e0e7ff;
}
.bhp-resume-list {
  margin: 4px 0 0;
  padding-left: 16px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.bhp-resume-list li {
  margin: 0;
}
.bhp-resume-analysis-empty {
  color: var(--bhp-text-3);
}
.bhp-resume-raw-toggle {
  font-size: 11px;
  color: var(--primary-color);
  background: none;
  border: none;
  padding: 0;
  cursor: pointer;
  text-decoration: underline;
}
.bhp-resume-raw-text {
  margin-top: 6px;
  padding: 8px;
  border-radius: 8px;
  background: #fff;
  border: 1px solid var(--bhp-border);
  max-height: 150px;
  overflow: auto;
  white-space: pre-wrap;
  font-size: 11px;
  color: var(--bhp-text-2);
  display: none;
}
.bhp-resume-raw-text.is-visible {
  display: block;
}

/* AI 个性化开场白 */
.bhp-ai-greeting {
  margin-top: 12px;
  border-top: 1px dashed var(--bhp-border);
  padding-top: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.bhp-ai-greeting-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}
.bhp-ai-greeting-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--bhp-text);
}
.bhp-ai-greeting-desc {
  font-size: 11.5px;
  color: var(--bhp-text-3);
  margin-top: 2px;
  line-height: 1.5;
}
.bhp-ai-greeting-row {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
}
.bhp-ai-greeting-row .bhp-input {
  flex: 1;
  min-width: 150px;
}
#greet-preview-input {
  width: 100%;
  min-height: 70px;
  resize: vertical;
  font-family: inherit;
  font-size: 12.5px;
  line-height: 1.6;
}
#greet-preview-status {
  font-size: 11.5px;
  color: var(--bhp-text-3);
}
#greet-preview-status.is-success {
  color: #16a34a;
}
#greet-preview-status.is-error {
  color: #dc2626;
}

/* 投递数据分析 */
.bhp-analytics {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.bhp-analytics-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.bhp-analytics-title {
  font-size: 14px;
  font-weight: 700;
  color: var(--bhp-text);
}
.bhp-analytics-actions {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
.bhp-analytics-actions .bhp-btn {
  padding: 5px 10px;
  font-size: 11.5px;
  border-radius: 8px;
}
.bhp-analytics-cards {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 8px;
}
.bhp-analytics-card {
  background: #fff;
  border: 1px solid var(--bhp-border);
  border-radius: 12px;
  padding: 9px 8px;
  text-align: center;
}
.bhp-analytics-card-value {
  font-size: 19px;
  font-weight: 800;
  color: var(--bhp-text);
  line-height: 1.2;
}
.bhp-analytics-card-label {
  font-size: 10.5px;
  color: var(--bhp-text-3);
  margin-top: 3px;
}
.bhp-analytics-card.is-primary .bhp-analytics-card-value {
  color: var(--primary-color);
}
.bhp-analytics-card.is-success .bhp-analytics-card-value {
  color: #059669;
}
.bhp-analytics-card.is-warning .bhp-analytics-card-value {
  color: #d97706;
}
.bhp-analytics-card.is-danger .bhp-analytics-card-value {
  color: #dc2626;
}
.bhp-analytics-section {
  background: #fff;
  border: 1px solid var(--bhp-border);
  border-radius: 13px;
  padding: 11px 12px;
}
.bhp-analytics-section-title {
  font-size: 12.5px;
  font-weight: 700;
  color: var(--bhp-text);
  margin-bottom: 8px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.bhp-analytics-section-sub {
  font-size: 10.5px;
  font-weight: 400;
  color: var(--bhp-text-3);
}
.bhp-trend-chart {
  display: flex;
  align-items: flex-end;
  gap: 5px;
  height: 132px;
  padding: 4px 2px 0;
}
.bhp-trend-col {
  flex: 1;
  min-width: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: flex-end;
  gap: 3px;
}
.bhp-trend-count {
  font-size: 9.5px;
  color: var(--bhp-text-3);
  height: 12px;
  line-height: 12px;
}
.bhp-trend-bar-wrap {
  flex: 1;
  width: 100%;
  display: flex;
  align-items: flex-end;
  justify-content: center;
  min-height: 0;
}
.bhp-trend-bar {
  width: 100%;
  max-width: 22px;
  min-height: 3px;
  border-radius: 6px 6px 2px 2px;
  background: linear-gradient(180deg, #60a5fa, #2563eb);
  transition: height 0.3s ease;
}
.bhp-trend-col.is-today .bhp-trend-bar {
  background: linear-gradient(180deg, #34d399, #059669);
}
.bhp-trend-col.is-zero .bhp-trend-bar {
  background: #e2e8f0;
}
.bhp-trend-label {
  font-size: 9px;
  color: var(--bhp-text-3);
  white-space: nowrap;
  line-height: 1.2;
}
.bhp-trend-col.is-today .bhp-trend-label {
  color: #059669;
  font-weight: 700;
}
.bhp-dist-list {
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.bhp-dist-row {
  display: grid;
  grid-template-columns: minmax(70px, 130px) minmax(0, 1fr) 58px;
  align-items: center;
  gap: 8px;
  font-size: 12px;
}
.bhp-dist-name {
  color: var(--bhp-text-2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bhp-dist-track {
  height: 8px;
  border-radius: 999px;
  background: #f1f5f9;
  overflow: hidden;
}
.bhp-dist-fill {
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, #60a5fa, #2563eb);
  min-width: 2px;
}
.bhp-dist-row.is-2 .bhp-dist-fill {
  background: linear-gradient(90deg, #34d399, #059669);
}
.bhp-dist-row.is-3 .bhp-dist-fill {
  background: linear-gradient(90deg, #fbbf24, #d97706);
}
.bhp-dist-row.is-4 .bhp-dist-fill {
  background: linear-gradient(90deg, #a78bfa, #7c3aed);
}
.bhp-dist-row.is-5 .bhp-dist-fill {
  background: linear-gradient(90deg, #f472b6, #db2777);
}
.bhp-dist-row.is-6 .bhp-dist-fill {
  background: linear-gradient(90deg, #22d3ee, #0891b2);
}
.bhp-dist-count {
  text-align: right;
  color: var(--bhp-text-3);
  font-size: 11px;
  white-space: nowrap;
}
.bhp-analytics-empty {
  text-align: center;
  padding: 28px 14px;
  color: var(--bhp-text-3);
  font-size: 12.5px;
  line-height: 1.7;
}
.bhp-analytics-lock {
  text-align: center;
  padding: 38px 18px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
}
.bhp-analytics-lock-icon {
  font-size: 26px;
}
.bhp-analytics-lock-title {
  font-size: 15px;
  font-weight: 700;
  color: var(--bhp-text);
}
.bhp-analytics-lock-desc {
  font-size: 12px;
  color: var(--bhp-text-3);
  line-height: 1.6;
  max-width: 360px;
}
.bhp-analytics-legend {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 10px;
  font-size: 11px;
  color: var(--bhp-text-3);
}
.bhp-analytics-footnote {
  font-size: 11px;
  color: var(--bhp-text-3);
  line-height: 1.6;
  text-align: center;
}

@media (max-width: 640px) {
  .bhp-analytics-cards {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}

@media (max-width: 480px) {
  #boss-pro-panel.bhp-panel {
    top: 12px;
    right: 12px;
    width: calc(100vw - 24px);
    padding: 13px;
  }
  .bhp-filter-grid {
    grid-template-columns: 1fr;
  }
  .bhp-welcome-grid {
    grid-template-columns: 1fr;
  }
  .bhp-stats-grid {
    gap: 4px;
  }
  .bhp-stat-value {
    font-size: 15px;
  }
  .bhp-welcome-hero {
    padding: 22px 20px 20px;
  }
  .bhp-welcome-body {
    padding: 18px 20px 4px;
  }
  .bhp-welcome-footer {
    padding: 14px 20px 20px;
  }
  #boss-settings-dialog {
    height: min(88vh, 728px);
  }
}

/* ================================================================
   新拟物派（Neumorphism）主题覆盖
   元素与背景同色 #e0e5ec，仅用左上高光 / 右下暗影区分凸起与凹陷
   ================================================================ */
#boss-pro-panel,
#boss-settings-dialog,
#boss-activation-dialog,
#letter-overlay .bhp-welcome,
#guide-tooltip.bhp-guide-tooltip,
#boss-mini-icon,
.bhp-toast-stack {
  --primary-color: #6d5dfc !important;
  --primary-rgb: 109, 93, 252 !important;
  --bhp-primary-2: #6d5dfc !important;
  --bhp-text: #3d4451;
  --bhp-text-2: #566070;
  --bhp-text-3: #7c8697;
  --bhp-border: transparent;
  --bhp-surface: #e0e5ec;
  --bhp-surface-2: #e0e5ec;
}

#boss-pro-panel *,
#boss-settings-dialog *,
#boss-activation-dialog *,
#letter-overlay *,
#guide-tooltip *,
.bhp-toast-stack * {
  text-shadow: none !important;
}

#boss-pro-panel *:focus-visible,
#boss-settings-dialog *:focus-visible,
#boss-activation-dialog *:focus-visible,
#letter-overlay *:focus-visible,
#boss-mini-icon:focus-visible {
  outline: 3px solid rgba(109, 93, 252, 0.55) !important;
  outline-offset: 3px !important;
}

/* ---------- 主面板 ---------- */
#boss-pro-panel.bhp-panel {
  background: #e0e5ec !important;
  border: none !important;
  border-radius: 24px !important;
  padding: 18px !important;
  color: #3d4451 !important;
  box-shadow: 12px 12px 28px #b8bcc2, -12px -12px 28px #ffffff !important;
  font-family: var(--bhp-font) !important;
  scrollbar-color: #b8bcc2 transparent !important;
}
#boss-pro-panel .bhp-panel-top {
  border-bottom: none !important;
  padding: 2px 2px 12px !important;
  margin-bottom: 14px !important;
}
#boss-pro-panel .bhp-brand-icon {
  border-radius: 14px !important;
  color: #6d5dfc !important;
  background: #e0e5ec !important;
  box-shadow: 5px 5px 10px #b8bcc2, -5px -5px 10px #ffffff !important;
}
#boss-pro-panel .bhp-brand-title {
  font-size: 16px !important;
  font-weight: 600 !important;
  color: #3d4451 !important;
  letter-spacing: -0.01em !important;
}
#boss-pro-panel .bhp-brand-accent {
  color: #6d5dfc !important;
}
#boss-pro-panel .bhp-brand-sub {
  color: #7c8697 !important;
  font-weight: 400 !important;
  letter-spacing: 0.04em !important;
}
.bhp-icon-btn {
  width: 34px !important;
  height: 34px !important;
  border-radius: 12px !important;
  border: none !important;
  background: #e0e5ec !important;
  color: #5b6472 !important;
  box-shadow: 4px 4px 8px #b8bcc2, -4px -4px 8px #ffffff !important;
  transition: box-shadow 0.2s ease-out, color 0.2s ease-out !important;
}
.bhp-icon-btn:hover {
  background: #e0e5ec !important;
  border: none !important;
  color: #6d5dfc !important;
  transform: none !important;
  box-shadow: 2px 2px 4px #b8bcc2, -2px -2px 4px #ffffff !important;
}
.bhp-icon-btn:active {
  box-shadow: inset 3px 3px 6px #b8bcc2, inset -3px -3px 6px #ffffff !important;
}
.bhp-icon-btn.is-active,
.bhp-icon-btn.is-active:hover {
  background: #e0e5ec !important;
  border: none !important;
  color: #6d5dfc !important;
  box-shadow: inset 3px 3px 6px #b8bcc2, inset -3px -3px 6px #ffffff !important;
  transform: none !important;
}

/* ---------- 面板内卡片 / 仪表盘 / 日志 ---------- */
#boss-pro-panel .bhp-section,
#boss-pro-panel .bhp-stats {
  background: #e0e5ec !important;
  border: none !important;
  border-radius: 22px !important;
  padding: 16px !important;
  margin-bottom: 18px !important;
  box-shadow: 6px 6px 12px #b8bcc2, -6px -6px 12px #ffffff !important;
}
.bhp-section-title,
.bhp-stats-title {
  font-size: 11.5px !important;
  font-weight: 500 !important;
  letter-spacing: 0.08em !important;
  color: #7c8697 !important;
  text-transform: uppercase !important;
}
.bhp-section-badge {
  font-size: 10.5px !important;
  font-weight: 500 !important;
  padding: 4px 10px !important;
  letter-spacing: 0.04em !important;
  color: #6d5dfc !important;
  background: #e0e5ec !important;
  box-shadow: inset 2px 2px 5px #b8bcc2, inset -2px -2px 5px #ffffff !important;
}
.bhp-stats-grid {
  gap: 10px !important;
}
.bhp-stat {
  background: #e0e5ec !important;
  border: none !important;
  border-radius: 16px !important;
  padding: 12px 2px 10px !important;
  box-shadow: 4px 4px 8px #b8bcc2, -4px -4px 8px #ffffff !important;
}
.bhp-stat::before {
  display: none !important;
}
.bhp-stat.scanned { --stat-color: #3d4451; }
.bhp-stat.matched { --stat-color: #6d5dfc; }
.bhp-stat.success { --stat-color: #2a9d94; }
.bhp-stat.skipped { --stat-color: #7c8697; }
.bhp-stat.failed { --stat-color: #ff6b6b; }
.bhp-stat-value {
  font-size: 18px !important;
  font-weight: 600 !important;
  color: var(--stat-color, #3d4451) !important;
  font-variant-numeric: tabular-nums;
}
.bhp-stat-label {
  font-size: 10.5px !important;
  font-weight: 400 !important;
  color: #7c8697 !important;
  margin-top: 4px !important;
}
.bhp-stats-meta > div,
#daily-apply-info,
#api-cache-info {
  color: #7c8697 !important;
  font-size: 11.5px !important;
}
#daily-apply-info::before,
#api-cache-info::before {
  background: #4ecdc4 !important;
  box-shadow: 0 0 0 3px rgba(78, 205, 196, 0.2) !important;
}
#api-cache-info::before {
  background: #6d5dfc !important;
  box-shadow: 0 0 0 3px rgba(109, 93, 252, 0.18) !important;
}
#daily-apply-info.is-limit {
  color: #ff6b6b !important;
  font-weight: 500 !important;
}
#daily-apply-info.is-limit::before {
  background: #ff6b6b !important;
  box-shadow: 0 0 0 3px rgba(255, 107, 107, 0.2) !important;
}
.bhp-dot {
  background: #4ecdc4 !important;
  box-shadow: 0 0 0 3px rgba(78, 205, 196, 0.2) !important;
}
.bhp-dot.is-blue {
  background: #6d5dfc !important;
  box-shadow: 0 0 0 3px rgba(109, 93, 252, 0.18) !important;
}
.bhp-footer {
  border-top: none !important;
  padding-top: 12px !important;
  color: #7c8697 !important;
  font-size: 11px !important;
  font-weight: 400 !important;
}

#pro-log,
#pro-log.boss-joblist-log,
#pro-log.boss-chat-log {
  background: #e0e5ec !important;
  border: none !important;
  border-radius: 18px !important;
  padding: 12px !important;
  color: #5b6472 !important;
  font-family: var(--bhp-font) !important;
  font-size: 12px !important;
  box-shadow: inset 5px 5px 10px #b8bcc2, inset -5px -5px 10px #ffffff !important;
  scrollbar-color: #b8bcc2 transparent !important;
}
#pro-log .log-item {
  border-left: none !important;
  border-radius: 10px !important;
  padding: 4px 10px !important;
  margin-bottom: 4px !important;
  color: #5b6472 !important;
  font-size: 12px !important;
  font-weight: 400 !important;
  line-height: 1.6 !important;
  background: transparent !important;
}
#pro-log .log-item:hover {
  background: #e0e5ec !important;
  box-shadow: inset 2px 2px 5px #b8bcc2, inset -2px -2px 5px #ffffff !important;
}
#pro-log .log-item.is-success {
  color: #2a9d94 !important;
  background: #e0e5ec !important;
  box-shadow: inset 2px 2px 5px #b8bcc2, inset -2px -2px 5px #ffffff !important;
}
#pro-log .log-item.is-error {
  color: #ff6b6b !important;
  background: #e0e5ec !important;
  box-shadow: inset 2px 2px 5px #b8bcc2, inset -2px -2px 5px #ffffff !important;
}
#pro-log .log-item.is-skip {
  color: #7c8697 !important;
  background: #e0e5ec !important;
  box-shadow: inset 2px 2px 5px #b8bcc2, inset -2px -2px 5px #ffffff !important;
}
#pro-log .log-item.is-active {
  color: #6d5dfc !important;
  background: #e0e5ec !important;
  box-shadow: inset 2px 2px 5px #b8bcc2, inset -2px -2px 5px #ffffff !important;
}

/* ---------- 输入框 / 下拉框 / 文本域（凹陷） ---------- */
.bhp-input,
.bhp-select,
.bhp-textarea,
#activation-code-input,
.bhp-comment-input,
.greeting-input {
  background: #e0e5ec !important;
  color: #3d4451 !important;
  border: none !important;
  border-radius: 16px !important;
  padding: 11px 14px !important;
  font-size: 13px !important;
  font-weight: 400 !important;
  font-family: var(--bhp-font) !important;
  box-shadow: inset 5px 5px 10px #b8bcc2, inset -5px -5px 10px #ffffff !important;
  transition: box-shadow 0.2s ease-out !important;
}
.bhp-input:hover,
.bhp-select:hover,
.bhp-textarea:hover {
  background: #e0e5ec !important;
  border: none !important;
  box-shadow: inset 5px 5px 10px #b8bcc2, inset -5px -5px 10px #ffffff !important;
}
.bhp-input:focus,
.bhp-select:focus,
.bhp-textarea:focus,
.bhp-comment-input:focus,
#activation-code-input:focus {
  background: #e0e5ec !important;
  border: none !important;
  outline: none !important;
  box-shadow: inset 4px 4px 8px rgba(109, 93, 252, 0.38), inset -4px -4px 8px rgba(255, 255, 255, 0.95) !important;
}
.bhp-input::placeholder,
.bhp-textarea::placeholder {
  color: #8a93a3 !important;
  opacity: 1 !important;
}
.bhp-textarea {
  line-height: 1.65 !important;
  resize: vertical !important;
}
.bhp-textarea.is-locked {
  opacity: 0.55 !important;
  cursor: not-allowed !important;
}
.bhp-field-label {
  font-size: 12px !important;
  font-weight: 500 !important;
  color: #5b6472 !important;
  letter-spacing: 0.02em !important;
  margin-bottom: 2px !important;
}
.bhp-field {
  gap: 7px !important;
}
.bhp-filter-grid,
.bhp-ai-grid {
  gap: 14px !important;
}
.bhp-field-hint {
  color: #7c8697 !important;
  font-size: 11.5px !important;
  line-height: 1.6 !important;
  margin-top: 10px !important;
}
.bhp-delay-sep,
.bhp-delay-unit {
  color: #7c8697 !important;
  font-weight: 500 !important;
}
#greet-preview-input {
  background: #e0e5ec !important;
  box-shadow: inset 5px 5px 10px #b8bcc2, inset -5px -5px 10px #ffffff !important;
  border: none !important;
  border-radius: 16px !important;
  padding: 11px 14px !important;
  color: #3d4451 !important;
  font-family: var(--bhp-font) !important;
  font-size: 13px !important;
  line-height: 1.6 !important;
}
#greet-preview-input:focus {
  box-shadow: inset 4px 4px 8px rgba(109, 93, 252, 0.38), inset -4px -4px 8px rgba(255, 255, 255, 0.95) !important;
  outline: none !important;
}

/* ---------- 按钮（凸起 → hover 减模糊 → 按下凹陷） ---------- */
.bhp-btn,
.boss-btn {
  background: #e0e5ec !important;
  color: #3d4451 !important;
  border: none !important;
  border-radius: 16px !important;
  font-family: var(--bhp-font) !important;
  font-size: 14px !important;
  font-weight: 500 !important;
  letter-spacing: 0.01em !important;
  box-shadow: 6px 6px 12px #b8bcc2, -6px -6px 12px #ffffff !important;
  transition: box-shadow 0.2s ease-out, color 0.2s ease-out !important;
  transform: none !important;
  filter: none !important;
}
.bhp-btn:hover,
.boss-btn:hover {
  background: #e0e5ec !important;
  color: #6d5dfc !important;
  border: none !important;
  transform: none !important;
  filter: none !important;
  box-shadow: 3px 3px 6px #b8bcc2, -3px -3px 6px #ffffff !important;
}
.bhp-btn:active,
.boss-btn:active {
  box-shadow: inset 4px 4px 8px #b8bcc2, inset -4px -4px 8px #ffffff !important;
  transform: none !important;
}
.bhp-btn:disabled,
.boss-btn:disabled {
  opacity: 0.5 !important;
  color: #7c8697 !important;
  background: #e0e5ec !important;
  box-shadow: 3px 3px 6px #b8bcc2, -3px -3px 6px #ffffff !important;
  cursor: not-allowed !important;
  transform: none !important;
  filter: none !important;
}
.bhp-btn-primary,
.boss-btn.bhp-btn-primary {
  background: #6d5dfc !important;
  color: #ffffff !important;
  border: none !important;
  box-shadow: 5px 5px 12px rgba(109, 93, 252, 0.42), -4px -4px 10px #ffffff !important;
}
.bhp-btn-primary:hover,
.boss-btn.bhp-btn-primary:hover {
  background: #6d5dfc !important;
  color: #ffffff !important;
  box-shadow: 3px 3px 6px rgba(109, 93, 252, 0.48), -2px -2px 6px #ffffff !important;
}
.bhp-btn-primary:active,
.boss-btn.bhp-btn-primary:active {
  background: #6d5dfc !important;
  color: #ffffff !important;
  box-shadow: inset 4px 4px 8px rgba(56, 42, 180, 0.5), inset -3px -3px 8px rgba(255, 255, 255, 0.28) !important;
}
.bhp-btn-primary:disabled,
.boss-btn.bhp-btn-primary:disabled {
  background: #6d5dfc !important;
  color: #ffffff !important;
  opacity: 0.5 !important;
  box-shadow: 3px 3px 6px rgba(109, 93, 252, 0.3), -3px -3px 6px #ffffff !important;
}
.boss-btn.is-running,
.bhp-btn.is-running {
  background: #ff6b6b !important;
  color: #ffffff !important;
  box-shadow: 5px 5px 12px rgba(255, 107, 107, 0.4), -4px -4px 10px #ffffff !important;
}
.boss-btn.is-running:hover,
.bhp-btn.is-running:hover {
  background: #ff6b6b !important;
  color: #ffffff !important;
  box-shadow: 3px 3px 6px rgba(255, 107, 107, 0.45), -2px -2px 6px #ffffff !important;
}
.bhp-btn-ghost,
.bhp-btn-soft {
  background: #e0e5ec !important;
  border: none !important;
  color: #5b6472 !important;
  box-shadow: 4px 4px 8px #b8bcc2, -4px -4px 8px #ffffff !important;
}
.bhp-btn-soft {
  color: #6d5dfc !important;
}
.bhp-btn-ghost:hover,
.bhp-btn-soft:hover {
  background: #e0e5ec !important;
  color: #6d5dfc !important;
  box-shadow: 2px 2px 4px #b8bcc2, -2px -2px 4px #ffffff !important;
}
.bhp-btn-ghost:active,
.bhp-btn-soft:active {
  box-shadow: inset 3px 3px 6px #b8bcc2, inset -3px -3px 6px #ffffff !important;
}
.bhp-btn-sm {
  border-radius: 13px !important;
  padding: 8px 14px !important;
  font-size: 12px !important;
  font-weight: 500 !important;
  box-shadow: 4px 4px 8px #b8bcc2, -4px -4px 8px #ffffff !important;
}
.bhp-btn-sm:hover {
  box-shadow: 2px 2px 4px #b8bcc2, -2px -2px 4px #ffffff !important;
}
.bhp-btn-icon-danger,
.bhp-btn-danger-soft {
  background: #e0e5ec !important;
  color: #ff6b6b !important;
  border: none !important;
  border-radius: 12px !important;
  box-shadow: 3px 3px 6px #b8bcc2, -3px -3px 6px #ffffff !important;
  font-weight: 500 !important;
}
.bhp-btn-icon-danger:hover,
.bhp-btn-danger-soft:hover {
  background: #e0e5ec !important;
  color: #ff6b6b !important;
  border: none !important;
  box-shadow: inset 3px 3px 6px #b8bcc2, inset -3px -3px 6px #ffffff !important;
}
.bhp-link-btn {
  color: #6d5dfc !important;
  background: transparent !important;
  font-weight: 500 !important;
  border-radius: 8px !important;
}
.bhp-link-btn:hover {
  background: #e0e5ec !important;
  box-shadow: inset 2px 2px 4px #b8bcc2, inset -2px -2px 4px #ffffff !important;
}

/* ---------- 开关（轨道凹陷 / 旋钮凸起 / 开启紫罗兰） ---------- */
.toggle-switch,
.toggle-switch.is-on {
  width: 50px !important;
  height: 28px !important;
  border-radius: 999px !important;
  background: #e0e5ec !important;
  box-shadow: inset 4px 4px 8px #b8bcc2, inset -4px -4px 8px #ffffff !important;
  transition: box-shadow 0.2s ease-out !important;
}
.toggle-switch.is-disabled {
  opacity: 0.5 !important;
  cursor: not-allowed !important;
}
.toggle-slider,
.toggle-switch.is-on .toggle-slider {
  top: 3px !important;
  left: 3px !important;
  width: 22px !important;
  height: 22px !important;
  border-radius: 50% !important;
  background: #e0e5ec !important;
  box-shadow: 3px 3px 6px #b8bcc2, -2px -2px 5px #ffffff !important;
  transition: transform 0.2s ease-out, background-color 0.2s ease-out, box-shadow 0.2s ease-out !important;
}
.toggle-switch.is-on .toggle-slider {
  transform: translateX(22px) !important;
  background: #6d5dfc !important;
  box-shadow: 2px 2px 5px rgba(109, 93, 252, 0.45), -2px -2px 4px #ffffff !important;
}

/* ---------- 弹窗 / 设置中心 ---------- */
.bhp-modal-backdrop {
  background: rgba(224, 229, 236, 0.66) !important;
  backdrop-filter: blur(8px) !important;
}
.bhp-modal {
  background: #e0e5ec !important;
  color: #3d4451 !important;
  border: none !important;
  border-radius: 24px !important;
  box-shadow: 14px 14px 34px #b8bcc2, -14px -14px 34px #ffffff !important;
  font-family: var(--bhp-font) !important;
  line-height: 1.6 !important;
}
#boss-settings-dialog,
#boss-activation-dialog {
  background: #e0e5ec !important;
}
.bhp-modal-header {
  background: #e0e5ec !important;
  color: #3d4451 !important;
  padding: 22px 24px 10px !important;
  border: none !important;
}
.bhp-modal-header::after {
  display: none !important;
}
.bhp-modal-header h2 {
  color: #3d4451 !important;
  font-size: 20px !important;
  font-weight: 600 !important;
  letter-spacing: -0.01em !important;
  line-height: 1.3 !important;
}
.bhp-modal-header p {
  color: #7c8697 !important;
  font-size: 12px !important;
  font-weight: 400 !important;
  margin-top: 4px !important;
}
.bhp-modal-close {
  width: 34px !important;
  height: 34px !important;
  border-radius: 12px !important;
  border: none !important;
  background: #e0e5ec !important;
  color: #5b6472 !important;
  box-shadow: 4px 4px 8px #b8bcc2, -4px -4px 8px #ffffff !important;
  transition: box-shadow 0.2s ease-out, color 0.2s ease-out !important;
  font-size: 13px !important;
}
.bhp-modal-close:hover {
  background: #e0e5ec !important;
  color: #ff6b6b !important;
  transform: none !important;
  box-shadow: inset 3px 3px 6px #b8bcc2, inset -3px -3px 6px #ffffff !important;
}
.bhp-modal-body {
  background: #e0e5ec !important;
  padding: 10px 24px 8px !important;
  scrollbar-color: #b8bcc2 transparent !important;
}
.bhp-modal-footer {
  background: #e0e5ec !important;
  border-top: none !important;
  padding: 16px 24px 22px !important;
  gap: 14px !important;
}
.bhp-modal-footer .bhp-btn {
  border-radius: 16px !important;
  min-width: 100px !important;
  padding: 11px 18px !important;
  box-shadow: 5px 5px 10px #b8bcc2, -5px -5px 10px #ffffff !important;
}
.bhp-modal-footer .bhp-btn:hover {
  box-shadow: 3px 3px 6px #b8bcc2, -3px -3px 6px #ffffff !important;
}
.bhp-modal-footer .bhp-btn-primary {
  box-shadow: 5px 5px 12px rgba(109, 93, 252, 0.42), -4px -4px 10px #ffffff !important;
}
.bhp-modal-footer .bhp-btn-primary:hover {
  box-shadow: 3px 3px 6px rgba(109, 93, 252, 0.48), -2px -2px 6px #ffffff !important;
}
.bhp-tabs {
  background: #e0e5ec !important;
  border-radius: 18px !important;
  padding: 6px !important;
  gap: 6px !important;
  margin-bottom: 20px !important;
  box-shadow: inset 4px 4px 8px #b8bcc2, inset -4px -4px 8px #ffffff !important;
}
.settings-tab {
  border-radius: 13px !important;
  background: transparent !important;
  color: #6b7585 !important;
  font-size: 13px !important;
  font-weight: 500 !important;
  padding: 9px 10px !important;
  box-shadow: none !important;
  transition: box-shadow 0.2s ease-out, color 0.2s ease-out !important;
}
.settings-tab:hover {
  color: #3d4451 !important;
  box-shadow: none !important;
}
.settings-tab.active {
  background: #e0e5ec !important;
  color: #6d5dfc !important;
  font-weight: 500 !important;
  box-shadow: 3px 3px 6px #b8bcc2, -3px -3px 6px #ffffff !important;
}
.setting-item {
  background: #e0e5ec !important;
  border: none !important;
  border-radius: 22px !important;
  padding: 18px 18px !important;
  margin-bottom: 20px !important;
  box-shadow: 6px 6px 12px #b8bcc2, -6px -6px 12px #ffffff !important;
  transition: box-shadow 0.2s ease-out !important;
}
.setting-item:hover {
  border: none !important;
  box-shadow: 6px 6px 12px #b8bcc2, -6px -6px 12px #ffffff !important;
}
.setting-item-title {
  font-size: 14px !important;
  font-weight: 500 !important;
  color: #3d4451 !important;
  margin-bottom: 5px !important;
}
.setting-item-desc {
  font-size: 12px !important;
  font-weight: 400 !important;
  color: #7c8697 !important;
  line-height: 1.6 !important;
}
.setting-item-head {
  gap: 16px !important;
}

/* ---------- 简历中心 / 自我介绍 / AI 配置 ---------- */
.bhp-ai-config.is-locked {
  opacity: 0.55 !important;
}
.bhp-resume-center {
  gap: 16px !important;
  margin-top: 16px !important;
}
.bhp-resume-toolbar {
  gap: 12px !important;
}
.bhp-resume-file-info {
  color: #7c8697 !important;
  font-size: 11.5px !important;
  font-weight: 400 !important;
}
.bhp-resume-library {
  gap: 14px !important;
}
.bhp-resume-empty {
  background: #e0e5ec !important;
  border: none !important;
  border-radius: 16px !important;
  padding: 16px !important;
  color: #7c8697 !important;
  font-size: 12px !important;
  box-shadow: inset 4px 4px 8px #b8bcc2, inset -4px -4px 8px #ffffff !important;
}
.bhp-resume-card {
  background: #e0e5ec !important;
  border: none !important;
  border-radius: 18px !important;
  padding: 13px 14px !important;
  gap: 8px !important;
  box-shadow: 4px 4px 8px #b8bcc2, -4px -4px 8px #ffffff !important;
  transition: box-shadow 0.2s ease-out !important;
}
.bhp-resume-card:hover {
  box-shadow: 3px 3px 6px #b8bcc2, -3px -3px 6px #ffffff !important;
}
.bhp-resume-card.is-selected {
  border: none !important;
  box-shadow: inset 4px 4px 8px #b8bcc2, inset -4px -4px 8px #ffffff !important;
}
.bhp-resume-card-head {
  gap: 8px !important;
}
.bhp-resume-card-name {
  font-size: 13.5px !important;
  font-weight: 500 !important;
  color: #3d4451 !important;
}
.bhp-resume-card-meta {
  font-size: 11.5px !important;
  color: #7c8697 !important;
}
.bhp-resume-card-actions {
  gap: 8px !important;
}
.bhp-resume-card-actions .bhp-btn {
  padding: 5px 11px !important;
  font-size: 11.5px !important;
  border-radius: 11px !important;
  box-shadow: 3px 3px 6px #b8bcc2, -3px -3px 6px #ffffff !important;
}
.bhp-resume-card-actions .bhp-btn:hover {
  box-shadow: 2px 2px 4px #b8bcc2, -2px -2px 4px #ffffff !important;
}
.bhp-resume-badge {
  font-size: 10px !important;
  font-weight: 500 !important;
  padding: 3px 9px !important;
  letter-spacing: 0.04em !important;
  background: #e0e5ec !important;
  border: none !important;
  color: #7c8697 !important;
  box-shadow: inset 2px 2px 5px #b8bcc2, inset -2px -2px 5px #ffffff !important;
}
.bhp-resume-badge.is-ai {
  color: #2a9d94 !important;
  background: #e0e5ec !important;
  border: none !important;
}
.bhp-resume-badge.is-default {
  color: #6d5dfc !important;
  background: #e0e5ec !important;
  border: none !important;
}
.bhp-resume-badge.is-warn {
  color: #7c8697 !important;
  background: #e0e5ec !important;
  border: none !important;
}
.bhp-resume-analysis {
  background: #e0e5ec !important;
  border: none !important;
  border-radius: 18px !important;
  padding: 16px !important;
  color: #566070 !important;
  font-size: 12px !important;
  line-height: 1.65 !important;
  box-shadow: inset 5px 5px 10px #b8bcc2, inset -5px -5px 10px #ffffff !important;
}
.bhp-resume-analysis-title {
  color: #3d4451 !important;
  font-size: 13.5px !important;
  font-weight: 500 !important;
  margin-bottom: 10px !important;
  gap: 8px !important;
}
.bhp-resume-profile-row {
  margin-top: 8px !important;
}
.bhp-resume-profile-label {
  color: #3d4451 !important;
  font-weight: 500 !important;
}
.bhp-resume-chips {
  gap: 8px !important;
  margin-top: 7px !important;
}
.bhp-chip {
  font-size: 11px !important;
  font-weight: 500 !important;
  padding: 4px 11px !important;
  border-radius: 999px !important;
  background: #e0e5ec !important;
  color: #6d5dfc !important;
  border: none !important;
  box-shadow: 3px 3px 6px #b8bcc2, -3px -3px 6px #ffffff !important;
}
.bhp-resume-list {
  margin-top: 6px !important;
  padding-left: 18px !important;
  gap: 4px !important;
}
.bhp-resume-analysis-empty {
  color: #7c8697 !important;
}
.bhp-resume-raw-toggle {
  margin-top: 12px !important;
  color: #6d5dfc !important;
  font-size: 11.5px !important;
  font-weight: 500 !important;
  text-decoration: none !important;
}
.bhp-resume-raw-toggle:hover {
  text-decoration: underline !important;
}
.bhp-resume-raw-text {
  margin-top: 8px !important;
  padding: 10px !important;
  border: none !important;
  border-radius: 12px !important;
  background: #e0e5ec !important;
  color: #566070 !important;
  box-shadow: inset 3px 3px 7px #b8bcc2, inset -3px -3px 7px #ffffff !important;
  font-size: 11.5px !important;
}
.bhp-ai-greeting {
  margin-top: 18px !important;
  padding-top: 18px !important;
  border-top: none !important;
  gap: 14px !important;
  position: relative;
}
.bhp-ai-greeting::before {
  content: "";
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 2px;
  border-radius: 999px;
  background: #e0e5ec;
  box-shadow: inset 0 1px 2px rgba(184, 188, 194, 0.7), inset 0 -1px 2px #ffffff;
}
.bhp-ai-greeting-title {
  font-size: 13.5px !important;
  font-weight: 500 !important;
  color: #3d4451 !important;
}
.bhp-ai-greeting-desc {
  color: #7c8697 !important;
  font-size: 11.5px !important;
  line-height: 1.6 !important;
  margin-top: 3px !important;
}
.bhp-ai-greeting-row {
  gap: 10px !important;
}
#ai-test-status,
#greet-preview-status {
  color: #7c8697 !important;
  font-size: 11.5px !important;
}
#ai-test-status.is-success,
#greet-preview-status.is-success {
  color: #2a9d94 !important;
}
#ai-test-status.is-error,
#greet-preview-status.is-error {
  color: #ff6b6b !important;
}

/* 自我介绍列表 */
.bhp-greetings {
  margin-top: 16px !important;
}
.bhp-greetings-list {
  background: #e0e5ec !important;
  border: none !important;
  border-radius: 16px !important;
  padding: 12px !important;
  gap: 12px !important;
  margin-bottom: 14px !important;
  box-shadow: inset 4px 4px 8px #b8bcc2, inset -4px -4px 8px #ffffff !important;
  scrollbar-color: #b8bcc2 transparent !important;
}
.bhp-greeting-item {
  background: #e0e5ec !important;
  border: none !important;
  border-radius: 14px !important;
  padding: 9px 10px !important;
  gap: 10px !important;
  box-shadow: 3px 3px 6px #b8bcc2, -3px -3px 6px #ffffff !important;
}
.bhp-greeting-index {
  color: #7c8697 !important;
  font-weight: 500 !important;
  font-size: 11.5px !important;
}
.greeting-input,
.bhp-greeting-input {
  background: #e0e5ec !important;
  border: none !important;
  border-radius: 10px !important;
  padding: 8px 11px !important;
  box-shadow: inset 3px 3px 6px #b8bcc2, inset -3px -3px 6px #ffffff !important;
  font-size: 12px !important;
}
.bhp-greetings-empty {
  color: #7c8697 !important;
}

/* 图片简历 / 文件列表 */
.bhp-resume-item {
  background: #e0e5ec !important;
  border: none !important;
  border-radius: 14px !important;
  padding: 10px 12px !important;
  box-shadow: inset 3px 3px 6px #b8bcc2, inset -3px -3px 6px #ffffff !important;
}
.bhp-resume-name {
  color: #566070 !important;
}
.bhp-file-info {
  color: #7c8697 !important;
}

/* 招聘者状态多选 */
#recruiter-status-select .select-header {
  background: #e0e5ec !important;
  border: none !important;
  border-radius: 16px !important;
  min-height: 44px !important;
  padding: 11px 14px !important;
  box-shadow: inset 5px 5px 10px #b8bcc2, inset -5px -5px 10px #ffffff !important;
}
#recruiter-status-select .select-header:hover {
  border: none !important;
  box-shadow: inset 4px 4px 8px rgba(109, 93, 252, 0.3), inset -4px -4px 8px rgba(255, 255, 255, 0.95) !important;
}
#recruiter-status-select .select-value {
  color: #3d4451 !important;
}
#recruiter-status-select .select-clear {
  color: #7c8697 !important;
}
#recruiter-status-select .select-clear:hover {
  color: #ff6b6b !important;
  background: #e0e5ec !important;
  box-shadow: inset 2px 2px 4px #b8bcc2, inset -2px -2px 4px #ffffff !important;
}
#recruiter-status-select .select-options {
  background: #e0e5ec !important;
  border: none !important;
  border-radius: 16px !important;
  padding: 10px !important;
  box-shadow: 10px 10px 22px #b8bcc2, -10px -10px 22px #ffffff !important;
  scrollbar-color: #b8bcc2 transparent !important;
}
#recruiter-status-select .select-option {
  border-radius: 11px !important;
  color: #5b6472 !important;
  padding: 10px 12px !important;
}
#recruiter-status-select .select-option:hover {
  background: #e0e5ec !important;
  color: #3d4451 !important;
  box-shadow: inset 2px 2px 5px #b8bcc2, inset -2px -2px 5px #ffffff !important;
}
#recruiter-status-select .select-option.selected {
  background: #e0e5ec !important;
  color: #6d5dfc !important;
  font-weight: 500 !important;
  box-shadow: inset 2px 2px 5px #b8bcc2, inset -2px -2px 5px #ffffff !important;
}
#recruiter-status-select .check-icon {
  color: #6d5dfc !important;
  font-weight: 500 !important;
}

/* ---------- 激活弹窗 ---------- */
.bhp-activation-body {
  background: #e0e5ec !important;
  padding: 10px 26px 26px !important;
}
.bhp-vip-badge {
  background: #e0e5ec !important;
  color: #6d5dfc !important;
  font-size: 11px !important;
  font-weight: 500 !important;
  letter-spacing: 0.08em !important;
  padding: 6px 14px !important;
  box-shadow: inset 3px 3px 6px #b8bcc2, inset -3px -3px 6px #ffffff !important;
}
.bhp-vip-title {
  color: #3d4451 !important;
  font-size: 20px !important;
  font-weight: 600 !important;
  margin: 16px 0 20px !important;
  letter-spacing: -0.01em !important;
}
.bhp-plan-grid {
  gap: 20px !important;
  padding-top: 14px !important;
  margin-bottom: 22px !important;
}
.bhp-plan-card,
.bhp-plan-card.is-featured {
  background: #e0e5ec !important;
  border: none !important;
  border-radius: 22px !important;
  padding: 20px 12px 16px !important;
  box-shadow: 6px 6px 12px #b8bcc2, -6px -6px 12px #ffffff !important;
}
.bhp-plan-tag {
  background: #e0e5ec !important;
  color: #7c8697 !important;
  font-size: 10px !important;
  font-weight: 500 !important;
  letter-spacing: 0.08em !important;
  padding: 4px 11px !important;
  box-shadow: 3px 3px 6px #b8bcc2, -3px -3px 6px #ffffff !important;
}
.bhp-plan-card.is-featured .bhp-plan-tag {
  background: #6d5dfc !important;
  color: #ffffff !important;
  box-shadow: 3px 3px 8px rgba(109, 93, 252, 0.4) !important;
}
.bhp-plan-name {
  font-size: 13px !important;
  font-weight: 500 !important;
  color: #5b6472 !important;
}
.bhp-plan-price {
  color: #3d4451 !important;
  font-size: 28px !important;
  font-weight: 600 !important;
  margin-top: 6px !important;
}
.bhp-plan-price span {
  color: #7c8697 !important;
  font-weight: 400 !important;
}
.bhp-plan-note {
  color: #7c8697 !important;
  font-size: 11.5px !important;
  font-weight: 400 !important;
  margin: 8px 0 14px !important;
}
.bhp-plan-btn {
  border: none !important;
  border-radius: 14px !important;
  padding: 10px 10px !important;
  font-size: 12.5px !important;
  font-weight: 500 !important;
  box-shadow: 4px 4px 8px #b8bcc2, -4px -4px 8px #ffffff !important;
  transition: box-shadow 0.2s ease-out !important;
}
.bhp-plan-btn-soft {
  background: #e0e5ec !important;
  color: #6d5dfc !important;
  border: none !important;
}
.bhp-plan-btn-soft:hover {
  background: #e0e5ec !important;
  box-shadow: 2px 2px 4px #b8bcc2, -2px -2px 4px #ffffff !important;
}
.bhp-plan-btn-primary {
  background: #6d5dfc !important;
  color: #ffffff !important;
  border: none !important;
  box-shadow: 4px 4px 10px rgba(109, 93, 252, 0.4), -3px -3px 8px #ffffff !important;
}
.bhp-plan-btn-primary:hover {
  background: #6d5dfc !important;
  color: #ffffff !important;
  filter: none !important;
  transform: none !important;
  box-shadow: 2px 2px 6px rgba(109, 93, 252, 0.45), -2px -2px 5px #ffffff !important;
}
.bhp-activation-divider {
  color: #7c8697 !important;
  font-size: 11.5px !important;
  font-weight: 500 !important;
  letter-spacing: 0.02em !important;
}
.bhp-activation-divider::before,
.bhp-activation-divider::after {
  height: 2px !important;
  background: #e0e5ec !important;
  box-shadow: inset 0 1px 2px rgba(184, 188, 194, 0.7), inset 0 -1px 2px #ffffff !important;
}
#activation-code-input {
  padding: 13px 14px !important;
  letter-spacing: 0.08em !important;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace !important;
  text-align: center !important;
}
#activation-status {
  color: #7c8697 !important;
  font-size: 12px !important;
}
#activation-status.is-error { color: #ff6b6b !important; }
#activation-status.is-success { color: #2a9d94 !important; }
#activate-btn {
  border-radius: 16px !important;
  background: #6d5dfc !important;
  color: #ffffff !important;
  box-shadow: 5px 5px 12px rgba(109, 93, 252, 0.42), -4px -4px 10px #ffffff !important;
}
.bhp-vip-link-row {
  color: #7c8697 !important;
  font-size: 12px !important;
}

/* ---------- 投递数据可视化 ---------- */
.bhp-analytics {
  gap: 20px !important;
}
.bhp-analytics-title {
  color: #3d4451 !important;
  font-size: 16px !important;
  font-weight: 600 !important;
  letter-spacing: -0.01em !important;
}
.bhp-analytics-actions {
  gap: 10px !important;
}
.bhp-analytics-actions .bhp-btn {
  background: #e0e5ec !important;
  color: #5b6472 !important;
  border: none !important;
  border-radius: 12px !important;
  box-shadow: 4px 4px 8px #b8bcc2, -4px -4px 8px #ffffff !important;
  font-weight: 500 !important;
  padding: 6px 12px !important;
  font-size: 11.5px !important;
}
.bhp-analytics-actions .bhp-btn:hover {
  color: #6d5dfc !important;
  box-shadow: 2px 2px 4px #b8bcc2, -2px -2px 4px #ffffff !important;
}
.bhp-analytics-actions .bhp-btn:active {
  box-shadow: inset 3px 3px 6px #b8bcc2, inset -3px -3px 6px #ffffff !important;
}
.bhp-analytics-cards {
  gap: 12px !important;
}
.bhp-analytics-card {
  background: #e0e5ec !important;
  border: none !important;
  border-radius: 18px !important;
  padding: 13px 6px 11px !important;
  box-shadow: 4px 4px 8px #b8bcc2, -4px -4px 8px #ffffff !important;
}
.bhp-analytics-card-value {
  font-size: 20px !important;
  font-weight: 600 !important;
  color: #3d4451 !important;
  line-height: 1.2 !important;
}
.bhp-analytics-card.is-primary .bhp-analytics-card-value { color: #6d5dfc !important; }
.bhp-analytics-card.is-success .bhp-analytics-card-value { color: #2a9d94 !important; }
.bhp-analytics-card.is-warning .bhp-analytics-card-value { color: #6d5dfc !important; }
.bhp-analytics-card.is-danger .bhp-analytics-card-value { color: #ff6b6b !important; }
.bhp-analytics-card-label {
  color: #7c8697 !important;
  font-size: 10.5px !important;
  font-weight: 400 !important;
  margin-top: 4px !important;
}
.bhp-analytics-section {
  background: #e0e5ec !important;
  border: none !important;
  border-radius: 22px !important;
  padding: 18px !important;
  box-shadow: 6px 6px 12px #b8bcc2, -6px -6px 12px #ffffff !important;
}
.bhp-analytics-section-title {
  color: #3d4451 !important;
  font-size: 14px !important;
  font-weight: 500 !important;
  margin-bottom: 12px !important;
}
.bhp-analytics-section-sub {
  color: #7c8697 !important;
  font-size: 11px !important;
  font-weight: 400 !important;
}
.bhp-trend-chart {
  height: 142px !important;
  gap: 6px !important;
}
.bhp-trend-count {
  color: #7c8697 !important;
  font-size: 10px !important;
}
.bhp-trend-bar {
  background: #6d5dfc !important;
  border-radius: 999px 999px 4px 4px !important;
  box-shadow: inset -2px -2px 4px rgba(255, 255, 255, 0.25), 2px 2px 6px rgba(109, 93, 252, 0.25) !important;
}
.bhp-trend-col.is-today .bhp-trend-bar {
  background: #4ecdc4 !important;
  box-shadow: 2px 2px 6px rgba(78, 205, 196, 0.35) !important;
}
.bhp-trend-col.is-zero .bhp-trend-bar {
  background: #e0e5ec !important;
  box-shadow: inset 1px 1px 3px #b8bcc2, inset -1px -1px 3px #ffffff !important;
}
.bhp-trend-label {
  color: #7c8697 !important;
  font-size: 9.5px !important;
}
.bhp-trend-col.is-today .bhp-trend-label {
  color: #2a9d94 !important;
  font-weight: 500 !important;
}
.bhp-dist-list {
  gap: 10px !important;
}
.bhp-dist-row {
  gap: 12px !important;
  font-size: 12px !important;
}
.bhp-dist-name {
  color: #566070 !important;
}
.bhp-dist-track {
  height: 10px !important;
  border-radius: 999px !important;
  background: #e0e5ec !important;
  box-shadow: inset 2px 2px 4px #b8bcc2, inset -2px -2px 4px #ffffff !important;
}
.bhp-dist-fill {
  border-radius: 999px !important;
  background: #6d5dfc !important;
  box-shadow: none !important;
}
.bhp-dist-row.is-2 .bhp-dist-fill { background: #4ecdc4 !important; }
.bhp-dist-row.is-3 .bhp-dist-fill { background: #6d5dfc !important; opacity: 0.72; }
.bhp-dist-row.is-4 .bhp-dist-fill { background: #4ecdc4 !important; opacity: 0.72; }
.bhp-dist-row.is-5 .bhp-dist-fill { background: #6d5dfc !important; opacity: 0.48; }
.bhp-dist-row.is-6 .bhp-dist-fill { background: #4ecdc4 !important; opacity: 0.48; }
.bhp-dist-count {
  color: #7c8697 !important;
  font-size: 11px !important;
}
.bhp-analytics-footnote {
  color: #7c8697 !important;
  font-size: 11px !important;
  line-height: 1.6 !important;
}
.bhp-analytics-empty {
  color: #7c8697 !important;
  font-size: 12px !important;
  line-height: 1.7 !important;
}
.bhp-analytics-lock-title {
  color: #3d4451 !important;
  font-weight: 500 !important;
  font-size: 16px !important;
}
.bhp-analytics-lock-desc {
  color: #7c8697 !important;
  font-size: 12px !important;
  line-height: 1.6 !important;
}
.bhp-analytics-lock-icon {
  width: 52px;
  height: 52px;
  border-radius: 16px;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 22px !important;
  background: #e0e5ec !important;
  box-shadow: inset 4px 4px 8px #b8bcc2, inset -4px -4px 8px #ffffff !important;
}
#analytics-activate-btn {
  border-radius: 16px !important;
  box-shadow: 5px 5px 12px rgba(109, 93, 252, 0.42), -4px -4px 10px #ffffff !important;
}

/* ---------- 评论 / 空状态 ---------- */
.bhp-comment-empty-icon {
  background: #e0e5ec !important;
  color: #6d5dfc !important;
  border-radius: 16px !important;
  box-shadow: inset 4px 4px 8px #b8bcc2, inset -4px -4px 8px #ffffff !important;
}
.bhp-comment-empty-title {
  color: #3d4451 !important;
  font-weight: 500 !important;
  font-size: 14px !important;
}
.bhp-comment-empty-desc,
.bhp-comments-empty,
.bhp-comments-loading {
  color: #7c8697 !important;
}
.bhp-comments-company {
  border-bottom: none !important;
  color: #3d4451 !important;
  font-weight: 500 !important;
  padding-bottom: 12px !important;
}
.bhp-comments-company::before {
  background: #6d5dfc !important;
}
.bhp-comment-card {
  background: #e0e5ec !important;
  border: none !important;
  border-radius: 16px !important;
  padding: 13px 14px !important;
  box-shadow: 4px 4px 8px #b8bcc2, -4px -4px 8px #ffffff !important;
}
.bhp-comment-card:hover {
  border: none !important;
  box-shadow: 2px 2px 5px #b8bcc2, -2px -2px 5px #ffffff !important;
}
.bhp-comment-text {
  color: #566070 !important;
}
.bhp-comment-meta {
  color: #7c8697 !important;
}
.bhp-comment-meta .who {
  color: #566070 !important;
  font-weight: 500 !important;
}
.bhp-comment-meta .avatar {
  background: #e0e5ec !important;
  color: #6d5dfc !important;
  box-shadow: inset 2px 2px 4px #b8bcc2, inset -2px -2px 4px #ffffff !important;
  font-weight: 500 !important;
}
.bhp-comment-form {
  background: #e0e5ec !important;
  border-top: none !important;
  padding: 14px 4px 4px !important;
  gap: 10px !important;
}
.bhp-comment-input {
  border-radius: 14px !important;
  padding: 10px 12px !important;
  font-size: 12px !important;
  box-shadow: inset 4px 4px 8px #b8bcc2, inset -4px -4px 8px #ffffff !important;
}
.bhp-comment-submit {
  background: #6d5dfc !important;
  color: #ffffff !important;
  border: none !important;
  border-radius: 14px !important;
  padding: 10px 16px !important;
  font-weight: 500 !important;
  box-shadow: 4px 4px 10px rgba(109, 93, 252, 0.38), -3px -3px 8px #ffffff !important;
}
.bhp-comment-submit:hover {
  filter: none !important;
  box-shadow: 2px 2px 5px rgba(109, 93, 252, 0.42), -2px -2px 4px #ffffff !important;
}

/* ---------- 迷你图标 / Toast ---------- */
.bhp-mini-icon {
  background: #e0e5ec !important;
  color: #6d5dfc !important;
  border: none !important;
  border-radius: 16px !important;
  box-shadow: 6px 6px 14px #b8bcc2, -6px -6px 14px #ffffff !important;
  transition: box-shadow 0.2s ease-out, color 0.2s ease-out !important;
}
.bhp-mini-icon:hover {
  background: #e0e5ec !important;
  transform: none !important;
  box-shadow: inset 4px 4px 8px #b8bcc2, inset -4px -4px 8px #ffffff !important;
}
.bhp-toast {
  background: #e0e5ec !important;
  color: #3d4451 !important;
  border: none !important;
  border-radius: 16px !important;
  box-shadow: 6px 6px 14px #b8bcc2, -6px -6px 14px #ffffff !important;
  font-family: var(--bhp-font) !important;
  font-weight: 500 !important;
  font-size: 13px !important;
}
.bhp-toast-icon {
  background: #e0e5ec !important;
  color: #2a9d94 !important;
  border: none !important;
  box-shadow: inset 2px 2px 5px #b8bcc2, inset -2px -2px 5px #ffffff !important;
  font-weight: 500 !important;
}
.bhp-toast-error .bhp-toast-icon {
  color: #ff6b6b !important;
}
.bhp-toast-info .bhp-toast-icon {
  color: #6d5dfc !important;
}

/* ---------- 欢迎弹窗 ---------- */
#letter-overlay.bhp-welcome-overlay {
  background: rgba(224, 229, 236, 0.72) !important;
  backdrop-filter: blur(10px) !important;
}
.bhp-welcome {
  background: #e0e5ec !important;
  border-radius: 24px !important;
  box-shadow: 14px 14px 34px #b8bcc2, -14px -14px 34px #ffffff !important;
  scrollbar-color: #b8bcc2 transparent !important;
}
.bhp-welcome-hero {
  background: #e0e5ec !important;
  color: #3d4451 !important;
  border-radius: 24px 24px 0 0 !important;
  padding: 30px 30px 16px !important;
}
.bhp-welcome-hero::before,
.bhp-welcome-hero::after {
  display: none !important;
}
.bhp-welcome-logo {
  background: #e0e5ec !important;
  color: #6d5dfc !important;
  border: none !important;
  border-radius: 16px !important;
  box-shadow: 6px 6px 12px #b8bcc2, -6px -6px 12px #ffffff !important;
  width: 48px !important;
  height: 48px !important;
}
.bhp-welcome-badge {
  background: #e0e5ec !important;
  color: #6d5dfc !important;
  border: none !important;
  font-size: 11px !important;
  font-weight: 500 !important;
  letter-spacing: 0.08em !important;
  text-transform: uppercase !important;
  padding: 6px 13px !important;
  box-shadow: inset 3px 3px 6px #b8bcc2, inset -3px -3px 6px #ffffff !important;
}
.bhp-welcome-hero h2 {
  color: #3d4451 !important;
  font-size: 28px !important;
  font-weight: 600 !important;
  letter-spacing: -0.01em !important;
  line-height: 1.3 !important;
  margin: 16px 0 8px !important;
}
.bhp-welcome-hero p {
  color: #6b7585 !important;
  font-size: 14px !important;
  font-weight: 400 !important;
  line-height: 1.6 !important;
  max-width: 460px !important;
}
.bhp-welcome-body {
  background: #e0e5ec !important;
  padding: 14px 30px 6px !important;
}
.bhp-welcome-grid {
  gap: 18px !important;
}
.bhp-welcome-feature {
  background: #e0e5ec !important;
  border: none !important;
  border-radius: 20px !important;
  padding: 18px !important;
  box-shadow: 6px 6px 12px #b8bcc2, -6px -6px 12px #ffffff !important;
}
.bhp-welcome-feature .ico {
  width: 36px !important;
  height: 36px !important;
  border-radius: 12px !important;
  background: #e0e5ec !important;
  color: #6d5dfc !important;
  box-shadow: inset 4px 4px 8px #b8bcc2, inset -4px -4px 8px #ffffff !important;
  font-weight: 500 !important;
  font-size: 14px !important;
  margin-bottom: 10px !important;
}
.bhp-welcome-feature h4 {
  color: #3d4451 !important;
  font-size: 14px !important;
  font-weight: 500 !important;
  margin-bottom: 6px !important;
}
.bhp-welcome-feature p {
  color: #7c8697 !important;
  font-size: 12px !important;
  line-height: 1.6 !important;
}
.bhp-welcome-tip {
  background: #e0e5ec !important;
  border: none !important;
  border-radius: 16px !important;
  color: #6b7585 !important;
  font-size: 12px !important;
  line-height: 1.6 !important;
  padding: 15px 16px !important;
  margin-top: 18px !important;
  box-shadow: inset 4px 4px 8px #b8bcc2, inset -4px -4px 8px #ffffff !important;
}
.bhp-welcome-footer {
  background: #e0e5ec !important;
  padding: 18px 30px 26px !important;
}
.bhp-welcome-footer-note {
  color: #7c8697 !important;
  font-size: 12px !important;
}
.bhp-welcome-footer .bhp-btn {
  background: #6d5dfc !important;
  color: #ffffff !important;
  border: none !important;
  border-radius: 16px !important;
  font-weight: 500 !important;
  box-shadow: 5px 5px 12px rgba(109, 93, 252, 0.4), -4px -4px 10px #ffffff !important;
  width: auto !important;
}
.bhp-welcome-footer .bhp-btn:hover {
  background: #6d5dfc !important;
  color: #ffffff !important;
  box-shadow: 3px 3px 6px rgba(109, 93, 252, 0.45), -2px -2px 5px #ffffff !important;
}

/* ---------- 新手引导 ---------- */
#guide-overlay.bhp-guide-overlay {
  background: rgba(224, 229, 236, 0.55) !important;
}
#guide-tooltip.bhp-guide-tooltip {
  background: #e0e5ec !important;
  color: #566070 !important;
  border: none !important;
  border-radius: 24px !important;
  box-shadow: 10px 10px 24px #b8bcc2, -10px -10px 24px #ffffff !important;
  overflow: hidden;
}
.bhp-guide-head {
  background: #e0e5ec !important;
  color: #3d4451 !important;
  border-radius: 24px 24px 0 0 !important;
  padding: 18px 20px 8px !important;
}
.bhp-guide-title {
  color: #6d5dfc !important;
  font-weight: 500 !important;
  font-size: 15px !important;
}
.bhp-guide-step {
  color: #7c8697 !important;
  font-size: 11px !important;
}
.bhp-guide-body {
  color: #566070 !important;
  font-size: 13px !important;
  line-height: 1.65 !important;
  padding: 8px 20px 14px !important;
}
.bhp-guide-body .highlight {
  color: #6d5dfc !important;
  font-weight: 500 !important;
}
.bhp-guide-body .warning {
  color: #ff6b6b !important;
  font-weight: 500 !important;
}
.bhp-guide-actions {
  background: #e0e5ec !important;
  border-top: none !important;
  padding: 8px 20px 18px !important;
  gap: 10px !important;
}
.bhp-guide-btn {
  background: #e0e5ec !important;
  color: #5b6472 !important;
  border: none !important;
  border-radius: 14px !important;
  font-weight: 500 !important;
  font-size: 12.5px !important;
  box-shadow: 4px 4px 8px #b8bcc2, -4px -4px 8px #ffffff !important;
  transition: box-shadow 0.2s ease-out, color 0.2s ease-out !important;
}
.bhp-guide-btn:hover {
  color: #6d5dfc !important;
  box-shadow: 2px 2px 4px #b8bcc2, -2px -2px 4px #ffffff !important;
}
.bhp-guide-btn-primary {
  background: #6d5dfc !important;
  color: #ffffff !important;
  box-shadow: 4px 4px 10px rgba(109, 93, 252, 0.4), -3px -3px 8px #ffffff !important;
}
.bhp-guide-btn-primary:hover {
  background: #6d5dfc !important;
  color: #ffffff !important;
  box-shadow: 2px 2px 6px rgba(109, 93, 252, 0.45), -2px -2px 5px #ffffff !important;
}
.guide-highlight {
  background: transparent !important;
  border-radius: 16px !important;
  box-shadow: 0 0 0 4px rgba(109, 93, 252, 0.32), 4px 4px 12px rgba(109, 93, 252, 0.18) !important;
}

/* ---------- 滚动条 ---------- */
#boss-pro-panel::-webkit-scrollbar-thumb,
.bhp-modal-body::-webkit-scrollbar-thumb,
#pro-log::-webkit-scrollbar-thumb,
.bhp-comments::-webkit-scrollbar-thumb,
.bhp-greetings-list::-webkit-scrollbar-thumb,
#recruiter-status-select .select-options::-webkit-scrollbar-thumb,
.bhp-welcome::-webkit-scrollbar-thumb {
  background: #b8bcc2 !important;
  border-radius: 999px !important;
}

/* ---------- 减少动态效果 ---------- */
@media (prefers-reduced-motion: reduce) {
  #boss-pro-panel *,
  #boss-pro-panel,
  #boss-settings-dialog *,
  #boss-activation-dialog *,
  #letter-overlay *,
  #guide-tooltip *,
  .bhp-toast-stack * {
    animation-duration: 0.001ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.001ms !important;
  }
}

/* ================================================================
   全新布局（独立设计）
   主面板工作台布局 + 控制中心侧边导航布局
   ================================================================ */
#boss-pro-panel.bhp-panel {
  top: 20px !important;
  right: 20px !important;
  width: min(452px, calc(100vw - 24px)) !important;
  max-height: calc(100vh - 40px) !important;
  padding: 20px !important;
  border-radius: 26px !important;
}
#boss-pro-panel .bhp-panel-top {
  align-items: center !important;
  padding: 0 2px 14px !important;
  margin-bottom: 18px !important;
}
#boss-pro-panel .bhp-brand-icon {
  width: 44px !important;
  height: 44px !important;
  border-radius: 15px !important;
}
#boss-pro-panel .bhp-brand-title {
  display: flex !important;
  align-items: center !important;
  gap: 7px !important;
  font-size: 17px !important;
}
.bhp-brand-ver {
  display: inline-flex;
  align-items: center;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 9.5px;
  font-weight: 500;
  letter-spacing: 0.04em;
  color: #7c8697 !important;
  background: #e0e5ec;
  box-shadow: inset 2px 2px 4px #b8bcc2, inset -2px -2px 4px #ffffff;
  line-height: 1.4;
}
#boss-pro-panel .bhp-header-actions {
  gap: 10px !important;
}
#boss-pro-panel .bhp-section,
#boss-pro-panel .bhp-stats {
  border-radius: 24px !important;
  padding: 18px !important;
  margin-bottom: 20px !important;
}
#boss-pro-panel .bhp-section-head {
  margin-bottom: 14px !important;
}
#boss-pro-panel .bhp-filter-grid {
  gap: 14px !important;
}
.bhp-action-dock {
  position: relative;
  margin-top: 18px !important;
  padding-top: 18px !important;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.bhp-action-dock::before {
  content: "";
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 2px;
  border-radius: 999px;
  background: #e0e5ec;
  box-shadow: inset 0 1px 2px rgba(184, 188, 194, 0.7), inset 0 -1px 2px #ffffff;
}
.bhp-action-dock .bhp-btn {
  width: 100% !important;
  padding: 14px 18px !important;
  font-size: 15px !important;
  border-radius: 18px !important;
}
.bhp-action-dock .bhp-field-hint {
  margin-top: 0 !important;
  text-align: center !important;
  padding: 0 4px !important;
}
#boss-pro-panel .bhp-stats-meta {
  flex-direction: row !important;
  flex-wrap: wrap !important;
  gap: 8px !important;
  margin-top: 14px !important;
}
#boss-pro-panel .bhp-stats-meta > div {
  padding: 6px 11px !important;
  border-radius: 999px !important;
  background: #e0e5ec !important;
  box-shadow: inset 2px 2px 5px #b8bcc2, inset -2px -2px 5px #ffffff !important;
  font-size: 11px !important;
  line-height: 1.4 !important;
}
.bhp-console {
  margin-bottom: 18px !important;
}
.bhp-console-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 4px 9px;
}
.bhp-console-title {
  font-size: 11.5px;
  font-weight: 500;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: #7c8697;
}
.bhp-console-state {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 11px;
  color: #7c8697;
}
.bhp-console-state i {
  display: inline-block;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #4ecdc4;
  box-shadow: 0 0 0 3px rgba(78, 205, 196, 0.2);
}
.bhp-console #pro-log {
  margin-bottom: 0 !important;
}

/* 控制中心：左侧导航 + 右侧内容区 */
#boss-settings-dialog {
  width: min(740px, calc(100vw - 28px)) !important;
  height: min(86vh, 780px) !important;
}
#boss-activation-dialog {
  width: min(440px, calc(100vw - 28px)) !important;
}
#boss-settings-dialog .bhp-modal-body {
  display: grid !important;
  grid-template-columns: 148px minmax(0, 1fr) !important;
  grid-template-rows: minmax(0, 1fr) !important;
  column-gap: 22px !important;
  row-gap: 0 !important;
  overflow: hidden !important;
  padding: 12px 24px 10px !important;
  align-items: stretch !important;
}
#boss-settings-dialog .bhp-tabs {
  grid-column: 1 !important;
  grid-row: 1 !important;
  flex-direction: column !important;
  align-self: start !important;
  padding: 8px !important;
  margin-bottom: 0 !important;
  gap: 8px !important;
  border-radius: 20px !important;
}
#boss-settings-dialog .settings-tab {
  flex: none !important;
  width: 100% !important;
  text-align: left !important;
  padding: 13px 15px !important;
  font-size: 13px !important;
  border-radius: 14px !important;
  white-space: nowrap !important;
}
#boss-settings-dialog .settings-tab.active {
  padding-left: 18px !important;
}
#boss-settings-dialog .bhp-tab-panel {
  grid-column: 2 !important;
  grid-row: 1 !important;
  min-height: 0 !important;
  overflow-y: auto !important;
  overflow-x: hidden !important;
  padding: 4px 8px 10px 2px !important;
  scrollbar-width: thin;
  scrollbar-color: #b8bcc2 transparent;
}
#boss-settings-dialog .bhp-tab-panel::-webkit-scrollbar {
  width: 6px;
}
#boss-settings-dialog .bhp-tab-panel::-webkit-scrollbar-thumb {
  background: #b8bcc2;
  border-radius: 999px;
}
#boss-settings-dialog .setting-item {
  margin-bottom: 20px !important;
}
#boss-settings-dialog .setting-item:last-child {
  margin-bottom: 6px !important;
}
#boss-settings-dialog .bhp-modal-footer {
  padding: 16px 24px 22px !important;
}

/* 欢迎弹窗：横向列表式特性布局 */
.bhp-welcome-grid {
  grid-template-columns: 1fr !important;
  gap: 16px !important;
}
.bhp-welcome-feature {
  display: grid !important;
  grid-template-columns: 46px minmax(0, 1fr) !important;
  grid-template-rows: auto auto !important;
  column-gap: 16px !important;
  align-items: center !important;
  padding: 16px 18px !important;
}
.bhp-welcome-feature .ico {
  grid-row: 1 / span 2 !important;
  width: 46px !important;
  height: 46px !important;
  margin-bottom: 0 !important;
  font-size: 16px !important;
}
.bhp-welcome-feature h4 {
  align-self: end !important;
  margin-bottom: 2px !important;
}
.bhp-welcome-feature p {
  align-self: start !important;
}

@media (max-width: 680px) {
  #boss-settings-dialog .bhp-modal-body {
    grid-template-columns: 1fr !important;
    grid-template-rows: auto minmax(0, 1fr) !important;
    row-gap: 14px !important;
    padding: 10px 18px 8px !important;
  }
  #boss-settings-dialog .bhp-tabs {
    grid-column: 1 !important;
    grid-row: 1 !important;
    flex-direction: row !important;
    padding: 6px !important;
    gap: 6px !important;
  }
  #boss-settings-dialog .settings-tab {
    text-align: center !important;
    padding: 10px 8px !important;
    font-size: 12.5px !important;
  }
  #boss-settings-dialog .settings-tab.active {
    padding-left: 8px !important;
  }
  #boss-settings-dialog .bhp-tab-panel {
    grid-column: 1 !important;
    grid-row: 2 !important;
    padding: 2px 4px 8px !important;
  }
}
@media (max-width: 480px) {
  #boss-pro-panel.bhp-panel {
    top: 12px !important;
    right: 12px !important;
    width: calc(100vw - 24px) !important;
    max-height: calc(100vh - 24px) !important;
    padding: 4px !important;
  }
}

/* ================================================================
   液态玻璃（Liquid Glass）主题覆盖
   纸面画布 #F3F2ED + 实色阅读卡片 #FCFCFA + 悬浮着色玻璃控件
   玻璃控件使用 SVG 位移滤镜（#bhp-liquid-glass-refract）做边缘折射，
   不支持时降级为磨砂模糊与一像素定向高光
   ================================================================ */
#boss-pro-panel,
#boss-settings-dialog,
#boss-activation-dialog,
#letter-overlay .bhp-welcome,
#guide-tooltip.bhp-guide-tooltip,
#boss-mini-icon,
.bhp-toast-stack {
  --primary-color: #25414A !important;
  --primary-rgb: 37, 65, 74 !important;
  --bhp-primary-2: #557B79 !important;
  --bhp-text: #202929;
  --bhp-text-2: #3c4a4a;
  --bhp-text-3: #6b7a79;
  --bhp-border: rgba(32, 41, 41, 0.1);
  --bhp-surface: #FCFCFA;
  --bhp-surface-2: #F3F2ED;
  --bhp-paper: #F3F2ED;
  --bhp-ink: #202929;
  --bhp-mist: #E4EFEB;
  --bhp-glint: rgba(255, 255, 255, 0.72);
  --bhp-focus: #557B79;
  --bhp-scene: #25414A;
  --bhp-font: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif !important;
}

/* ---------- 主面板：透明容器 + 悬浮玻璃头部 + 实色阅读卡片 ---------- */
#boss-pro-panel.bhp-panel {
  background: transparent !important;
  border: none !important;
  border-radius: 0 !important;
  box-shadow: none !important;
  padding: 4px !important;
  width: min(460px, calc(100vw - 24px)) !important;
  top: 20px !important;
  right: 20px !important;
  max-height: calc(100vh - 40px) !important;
  color: #202929 !important;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif !important;
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
  scrollbar-color: rgba(32, 41, 41, 0.28) transparent !important;
}
#boss-pro-panel .bhp-panel-top {
  position: relative !important;
  top: auto !important;
  z-index: 2 !important;
  flex-shrink: 0 !important;
  height: 64px !important;
  padding: 8px 10px 8px 10px !important;
  margin: 0 0 16px 0 !important;
  border-radius: 999px !important;
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.58) 0%, rgba(239, 245, 242, 0.66) 100%) !important;
  border: 1px solid rgba(255, 255, 255, 0.66) !important;
  box-shadow: 0 8px 24px rgba(19, 37, 41, 0.14), inset 0 1px 0 rgba(255, 255, 255, 0.84) !important;
  backdrop-filter: blur(20px) saturate(160%) !important;
  -webkit-backdrop-filter: blur(20px) saturate(160%) !important;
  overflow: hidden !important;
  cursor: move;
}
#boss-pro-panel .bhp-panel-top::before {
  content: "";
  position: absolute;
  top: 0;
  left: 22px;
  right: 22px;
  height: 1px;
  background: linear-gradient(90deg, transparent, rgba(255, 255, 255, 0.96), transparent);
  pointer-events: none;
}
#boss-pro-panel .bhp-brand-icon {
  width: 44px !important;
  height: 44px !important;
  border-radius: 50% !important;
  background: #25414A !important;
  color: #ffffff !important;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.35), 0 4px 10px rgba(19, 37, 41, 0.22) !important;
}
#boss-pro-panel .bhp-brand-title {
  font-size: 16px !important;
  font-weight: 600 !important;
  color: #202929 !important;
  letter-spacing: -0.01em !important;
  gap: 6px !important;
}
#boss-pro-panel .bhp-brand-accent {
  color: #25414A !important;
}
#boss-pro-panel .bhp-brand-sub {
  color: #4a5857 !important;
  font-size: 11px !important;
  font-weight: 400 !important;
  letter-spacing: 0.02em !important;
}
.bhp-brand-ver {
  background: rgba(228, 239, 235, 0.85) !important;
  color: #25414A !important;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.7) !important;
  border-radius: 999px !important;
  font-weight: 500 !important;
  font-size: 9.5px !important;
  padding: 2px 7px !important;
}
.bhp-icon-btn {
  width: 42px !important;
  height: 42px !important;
  border-radius: 50% !important;
  background: rgba(255, 255, 255, 0.24) !important;
  border: 1px solid rgba(255, 255, 255, 0.55) !important;
  color: #25414A !important;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.8), 0 4px 10px rgba(19, 37, 41, 0.1) !important;
  backdrop-filter: blur(12px) saturate(140%) !important;
  -webkit-backdrop-filter: blur(12px) saturate(140%) !important;
  transition: transform 0.42s cubic-bezier(0.2, 1.35, 0.3, 1), background-color 0.2s ease, border-color 0.2s ease, box-shadow 0.2s ease, color 0.2s ease !important;
}
.bhp-icon-btn:hover {
  background: rgba(255, 255, 255, 0.48) !important;
  border-color: rgba(255, 255, 255, 0.88) !important;
  color: #202929 !important;
  transform: none !important;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.92), 0 6px 16px rgba(19, 37, 41, 0.14) !important;
}
.bhp-icon-btn:active {
  transform: scale(0.96) !important;
  transition-duration: 0.11s !important;
  box-shadow: inset 0 2px 4px rgba(19, 37, 41, 0.12), 0 2px 6px rgba(19, 37, 41, 0.1) !important;
}
.bhp-icon-btn.is-active,
.bhp-icon-btn.is-active:hover {
  background: rgba(228, 239, 235, 0.78) !important;
  border: 1px solid rgba(85, 123, 121, 0.25) !important;
  color: #557B79 !important;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.7) !important;
  transform: none !important;
}

#boss-pro-panel .bhp-section,
#boss-pro-panel .bhp-stats {
  background: #FCFCFA !important;
  border: 1px solid rgba(32, 41, 41, 0.07) !important;
  border-radius: 24px !important;
  padding: 22px !important;
  margin-bottom: 16px !important;
  box-shadow: 0 8px 24px rgba(19, 37, 41, 0.1) !important;
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
}
#boss-pro-panel .bhp-section-head {
  margin-bottom: 16px !important;
}
.bhp-section-title,
.bhp-stats-title,
.bhp-console-title {
  font-size: 11.5px !important;
  font-weight: 500 !important;
  letter-spacing: 0.025em !important;
  text-transform: uppercase !important;
  color: #6b7a79 !important;
}
.bhp-section-badge {
  background: #E4EFEB !important;
  color: #25414A !important;
  border: 1px solid rgba(85, 123, 121, 0.16) !important;
  border-radius: 999px !important;
  box-shadow: none !important;
  font-size: 11px !important;
  font-weight: 500 !important;
  letter-spacing: 0.01em !important;
  padding: 4px 11px !important;
}
.bhp-field {
  gap: 7px !important;
}
.bhp-field-label {
  font-size: 12px !important;
  font-weight: 500 !important;
  letter-spacing: 0.02em !important;
  color: #3c4a4a !important;
  margin-bottom: 0 !important;
}
.bhp-field-hint {
  color: #6b7a79 !important;
  font-size: 12px !important;
  line-height: 1.5 !important;
  margin-top: 10px !important;
}
.bhp-action-dock {
  margin-top: 18px !important;
  padding-top: 18px !important;
  gap: 12px !important;
}
.bhp-action-dock::before {
  height: 1px !important;
  background: rgba(32, 41, 41, 0.08) !important;
  box-shadow: none !important;
}
.bhp-action-dock .bhp-field-hint {
  margin-top: 0 !important;
  text-align: center !important;
  font-size: 11.5px !important;
}

/* ---------- 液态玻璃输入控件（胶囊 / 清晰焦点环） ---------- */
.bhp-input,
.bhp-select,
.bhp-textarea,
#activation-code-input,
.bhp-comment-input,
.greeting-input,
#greet-preview-input {
  background: #F3F2ED !important;
  color: #202929 !important;
  border: 1px solid rgba(32, 41, 41, 0.1) !important;
  border-radius: 999px !important;
  padding: 11px 16px !important;
  min-height: 44px !important;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif !important;
  font-size: 13px !important;
  font-weight: 400 !important;
  box-shadow: inset 0 1px 2px rgba(19, 37, 41, 0.04) !important;
  transition: border-color 0.18s ease, box-shadow 0.18s ease, background-color 0.18s ease !important;
}
.bhp-textarea,
#greet-preview-input {
  border-radius: 18px !important;
  min-height: 96px !important;
  line-height: 1.55 !important;
  padding: 12px 15px !important;
}
.bhp-input::placeholder,
.bhp-textarea::placeholder {
  color: #6f7c7a !important;
  opacity: 1 !important;
}
.bhp-input:hover,
.bhp-select:hover,
.bhp-textarea:hover {
  background: #F7F6F1 !important;
  border-color: rgba(32, 41, 41, 0.18) !important;
  box-shadow: inset 0 1px 2px rgba(19, 37, 41, 0.04) !important;
}
.bhp-input:focus,
.bhp-select:focus,
.bhp-textarea:focus,
#greet-preview-input:focus,
.bhp-comment-input:focus,
#activation-code-input:focus {
  background: #FCFCFA !important;
  border-color: #557B79 !important;
  outline: none !important;
  box-shadow: 0 0 0 2px rgba(85, 123, 121, 0.38) !important;
}
.bhp-textarea.is-locked {
  opacity: 0.55 !important;
}
.bhp-delay-sep,
.bhp-delay-unit {
  color: #5f6d6b !important;
  font-weight: 500 !important;
}

/* ---------- 胶囊按钮：着色玻璃 / 按下 0.96 / 420ms 回弹 ---------- */
.bhp-btn,
.boss-btn {
  border-radius: 999px !important;
  min-height: 44px !important;
  padding: 12px 20px !important;
  background: rgba(252, 252, 250, 0.88) !important;
  color: #202929 !important;
  border: 1px solid rgba(32, 41, 41, 0.1) !important;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif !important;
  font-size: 14px !important;
  font-weight: 500 !important;
  letter-spacing: 0 !important;
  box-shadow: 0 4px 14px rgba(19, 37, 41, 0.08), inset 0 1px 0 rgba(255, 255, 255, 0.8) !important;
  backdrop-filter: blur(14px) saturate(140%) !important;
  -webkit-backdrop-filter: blur(14px) saturate(140%) !important;
  transition: transform 0.42s cubic-bezier(0.2, 1.35, 0.3, 1), box-shadow 0.2s ease, background-color 0.2s ease, border-color 0.2s ease, color 0.2s ease !important;
  transform: none !important;
}
.bhp-btn:hover,
.boss-btn:hover {
  background: rgba(252, 252, 250, 0.99) !important;
  color: #25414A !important;
  border-color: rgba(85, 123, 121, 0.35) !important;
  box-shadow: 0 6px 18px rgba(19, 37, 41, 0.12), inset 0 1px 0 rgba(255, 255, 255, 0.92) !important;
  transform: none !important;
  filter: none !important;
}
.bhp-btn:active,
.boss-btn:active {
  transform: scale(0.96) !important;
  transition-duration: 0.11s !important;
  box-shadow: 0 2px 8px rgba(19, 37, 41, 0.1), inset 0 1px 0 rgba(255, 255, 255, 0.7) !important;
}
.bhp-btn:disabled,
.boss-btn:disabled {
  opacity: 0.5 !important;
  color: #5f6d6b !important;
  background: rgba(243, 242, 237, 0.7) !important;
  border-color: rgba(32, 41, 41, 0.08) !important;
  box-shadow: 0 3px 10px rgba(19, 37, 41, 0.05) !important;
  transform: none !important;
  filter: none !important;
  cursor: not-allowed !important;
}
.bhp-btn-primary,
.boss-btn.bhp-btn-primary {
  background: linear-gradient(180deg, rgba(52, 88, 99, 0.97) 0%, #25414A 56%, #1f373f 100%) !important;
  color: #ffffff !important;
  border: 1px solid rgba(255, 255, 255, 0.16) !important;
  box-shadow: 0 8px 24px rgba(19, 37, 41, 0.24), inset 0 1px 0 rgba(255, 255, 255, 0.32) !important;
}
.bhp-btn-primary:hover,
.boss-btn.bhp-btn-primary:hover {
  background: linear-gradient(180deg, rgba(58, 97, 108, 0.98) 0%, #2a4752 56%, #23404a 100%) !important;
  color: #ffffff !important;
  border-color: rgba(255, 255, 255, 0.26) !important;
  box-shadow: 0 10px 28px rgba(19, 37, 41, 0.28), inset 0 1px 0 rgba(255, 255, 255, 0.4) !important;
}
.bhp-btn-primary:active,
.boss-btn.bhp-btn-primary:active {
  background: linear-gradient(180deg, #25414A 0%, #1f373f 100%) !important;
  color: #ffffff !important;
  transform: scale(0.96) !important;
  transition-duration: 0.11s !important;
  box-shadow: 0 3px 10px rgba(19, 37, 41, 0.2), inset 0 2px 4px rgba(0, 0, 0, 0.2) !important;
}
.bhp-btn-primary:disabled,
.boss-btn.bhp-btn-primary:disabled {
  background: #25414A !important;
  color: #ffffff !important;
  opacity: 0.5 !important;
  box-shadow: 0 3px 10px rgba(19, 37, 41, 0.12) !important;
}
.boss-btn.is-running,
.bhp-btn.is-running {
  background: linear-gradient(180deg, #5c8381 0%, #3f6462 100%) !important;
  color: #ffffff !important;
  border: 1px solid rgba(255, 255, 255, 0.18) !important;
  box-shadow: 0 8px 24px rgba(19, 37, 41, 0.2), inset 0 1px 0 rgba(255, 255, 255, 0.3) !important;
}
.boss-btn.is-running:hover,
.bhp-btn.is-running:hover {
  background: linear-gradient(180deg, #648d8b 0%, #456f6d 100%) !important;
  color: #ffffff !important;
}
.bhp-btn-ghost,
.bhp-btn-soft {
  background: #F3F2ED !important;
  color: #25414A !important;
  border: 1px solid rgba(32, 41, 41, 0.1) !important;
  box-shadow: 0 3px 10px rgba(19, 37, 41, 0.06), inset 0 1px 0 rgba(255, 255, 255, 0.7) !important;
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
}
.bhp-btn-ghost:hover,
.bhp-btn-soft:hover {
  background: #ffffff !important;
  color: #202929 !important;
  border-color: rgba(85, 123, 121, 0.3) !important;
  box-shadow: 0 5px 14px rgba(19, 37, 41, 0.1), inset 0 1px 0 rgba(255, 255, 255, 0.85) !important;
}
.bhp-btn-sm {
  min-height: 36px !important;
  padding: 8px 15px !important;
  font-size: 12px !important;
  font-weight: 500 !important;
  border-radius: 999px !important;
  box-shadow: 0 3px 10px rgba(19, 37, 41, 0.06), inset 0 1px 0 rgba(255, 255, 255, 0.72) !important;
}
.bhp-btn-sm:hover {
  box-shadow: 0 5px 14px rgba(19, 37, 41, 0.1), inset 0 1px 0 rgba(255, 255, 255, 0.85) !important;
}
.bhp-btn-icon-danger,
.bhp-btn-danger-soft {
  background: #F3F2ED !important;
  color: #7d3f37 !important;
  border: 1px solid rgba(32, 41, 41, 0.1) !important;
  border-radius: 999px !important;
  box-shadow: 0 2px 8px rgba(19, 37, 41, 0.06), inset 0 1px 0 rgba(255, 255, 255, 0.7) !important;
  font-weight: 500 !important;
}
.bhp-btn-icon-danger:hover,
.bhp-btn-danger-soft:hover {
  background: #ffffff !important;
  color: #7d3f37 !important;
  border-color: rgba(125, 63, 55, 0.28) !important;
  box-shadow: 0 4px 12px rgba(19, 37, 41, 0.1) !important;
}
.bhp-btn:focus-visible,
.boss-btn:focus-visible,
.bhp-icon-btn:focus-visible,
.bhp-modal-close:focus-visible,
.settings-tab:focus-visible,
.bhp-guide-btn:focus-visible,
.bhp-plan-btn:focus-visible {
  outline: 2px solid #557B79 !important;
  outline-offset: 2px !important;
}
.bhp-link-btn {
  color: #557B79 !important;
  background: transparent !important;
  font-weight: 500 !important;
  border-radius: 999px !important;
}
.bhp-link-btn:hover {
  background: #E4EFEB !important;
  box-shadow: none !important;
}

/* 仪表盘 / 统计 / 日志（实色阅读卡片内的次级表面） */
.bhp-stats-grid {
  gap: 10px !important;
}
#boss-pro-panel .bhp-stat {
  background: #F3F2ED !important;
  border: 1px solid rgba(32, 41, 41, 0.06) !important;
  border-radius: 18px !important;
  box-shadow: none !important;
  padding: 12px 2px 10px !important;
}
.bhp-stat::before {
  display: none !important;
}
.bhp-stat.scanned { --stat-color: #3c4a4a; }
.bhp-stat.matched { --stat-color: #25414A; }
.bhp-stat.success { --stat-color: #3d6660; }
.bhp-stat.skipped { --stat-color: #6b7a79; }
.bhp-stat.failed { --stat-color: #8c3b32; }
.bhp-stat-value {
  color: var(--stat-color, #202929) !important;
  font-weight: 600 !important;
  font-size: 18px !important;
}
.bhp-stat-label {
  color: #5f6d6b !important;
  font-weight: 400 !important;
  font-size: 10.5px !important;
}
#boss-pro-panel .bhp-stats-meta {
  gap: 8px !important;
  margin-top: 14px !important;
}
#boss-pro-panel .bhp-stats-meta > div {
  background: #F3F2ED !important;
  border: 1px solid rgba(32, 41, 41, 0.06) !important;
  box-shadow: none !important;
  border-radius: 999px !important;
  color: #3c4a4a !important;
  padding: 6px 12px !important;
  font-size: 11px !important;
}
#daily-apply-info::before,
#api-cache-info::before {
  background: #557B79 !important;
  box-shadow: none !important;
}
#api-cache-info::before {
  background: #25414A !important;
}
#daily-apply-info.is-limit {
  color: #8c3b32 !important;
  font-weight: 500 !important;
}
#daily-apply-info.is-limit::before {
  background: #8c3b32 !important;
  box-shadow: none !important;
}
.bhp-dot {
  background: #557B79 !important;
  box-shadow: 0 0 0 3px rgba(85, 123, 121, 0.16) !important;
}
.bhp-console {
  margin-bottom: 16px !important;
}
.bhp-console-head {
  padding: 0 10px 8px !important;
}
.bhp-console-state {
  color: #5f6d6b !important;
  font-size: 11px !important;
}
.bhp-console-state i {
  background: #557B79 !important;
  box-shadow: 0 0 0 3px rgba(85, 123, 121, 0.16) !important;
}
#pro-log,
#pro-log.boss-joblist-log,
#pro-log.boss-chat-log {
  background: #F3F2ED !important;
  border: 1px solid rgba(32, 41, 41, 0.08) !important;
  border-radius: 24px !important;
  padding: 16px !important;
  color: #33413f !important;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif !important;
  font-size: 12px !important;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.7) !important;
  scrollbar-color: rgba(32, 41, 41, 0.25) transparent !important;
}
#pro-log .log-item {
  background: transparent !important;
  border-left: none !important;
  border-radius: 10px !important;
  padding: 5px 8px !important;
  margin-bottom: 3px !important;
  color: #3c4a4a !important;
  font-size: 12px !important;
  line-height: 1.5 !important;
  box-shadow: none !important;
}
#pro-log .log-item:hover {
  background: rgba(255, 255, 255, 0.6) !important;
  box-shadow: none !important;
}
#pro-log .log-item.is-success {
  color: #3d6660 !important;
  background: rgba(228, 239, 235, 0.55) !important;
  box-shadow: none !important;
}
#pro-log .log-item.is-error {
  color: #8c3b32 !important;
  background: rgba(140, 59, 50, 0.07) !important;
  box-shadow: none !important;
}
#pro-log .log-item.is-skip {
  color: #6b7a79 !important;
  background: transparent !important;
  box-shadow: none !important;
}
#pro-log .log-item.is-active {
  color: #25414A !important;
  background: rgba(228, 239, 235, 0.55) !important;
  font-weight: 500 !important;
  box-shadow: none !important;
}
#boss-pro-panel .bhp-footer {
  background: rgba(239, 245, 242, 0.72) !important;
  border: 1px solid rgba(255, 255, 255, 0.6) !important;
  border-radius: 999px !important;
  padding: 10px 16px !important;
  color: #4a5857 !important;
  box-shadow: 0 4px 12px rgba(19, 37, 41, 0.08), inset 0 1px 0 rgba(255, 255, 255, 0.78) !important;
  backdrop-filter: blur(14px) saturate(140%) !important;
  -webkit-backdrop-filter: blur(14px) saturate(140%) !important;
  font-size: 11px !important;
}

/* ---------- 开关：胶囊轨道 + 玻璃旋钮 ---------- */
.toggle-switch,
.toggle-switch.is-on {
  width: 46px !important;
  height: 26px !important;
  border-radius: 999px !important;
  background: #E4EFEB !important;
  border: 1px solid rgba(32, 41, 41, 0.12) !important;
  box-shadow: inset 0 1px 3px rgba(19, 37, 41, 0.12) !important;
}
.toggle-switch.is-on {
  background: #557B79 !important;
  border-color: rgba(85, 123, 121, 0.5) !important;
}
.toggle-slider,
.toggle-switch.is-on .toggle-slider {
  top: 3px !important;
  left: 3px !important;
  width: 18px !important;
  height: 18px !important;
  border-radius: 50% !important;
  background: #FCFCFA !important;
  box-shadow: 0 2px 5px rgba(19, 37, 41, 0.22), inset 0 1px 0 rgba(255, 255, 255, 0.9) !important;
  transition: transform 0.2s cubic-bezier(0.3, 0.8, 0.3, 1.1), background-color 0.2s ease !important;
}
.toggle-switch.is-on .toggle-slider {
  transform: translateX(20px) !important;
  background: #ffffff !important;
  box-shadow: 0 2px 6px rgba(19, 37, 41, 0.25), inset 0 1px 0 rgba(255, 255, 255, 0.95) !important;
}

/* ---------- 弹窗 / 控制中心（纸张旁白 + 玻璃导航） ---------- */
.bhp-modal-backdrop {
  background: rgba(37, 65, 74, 0.3) !important;
  backdrop-filter: blur(6px) !important;
  -webkit-backdrop-filter: blur(6px) !important;
}
.bhp-modal {
  background: rgba(243, 242, 237, 0.94) !important;
  border: 1px solid rgba(255, 255, 255, 0.62) !important;
  border-radius: 28px !important;
  color: #202929 !important;
  box-shadow: 0 16px 40px rgba(19, 37, 41, 0.18), inset 0 1px 0 rgba(255, 255, 255, 0.78) !important;
  backdrop-filter: blur(24px) saturate(140%) !important;
  -webkit-backdrop-filter: blur(24px) saturate(140%) !important;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif !important;
  line-height: 1.5 !important;
}
#boss-settings-dialog,
#boss-activation-dialog {
  background: rgba(243, 242, 237, 0.94) !important;
}
.bhp-modal-header {
  background: transparent !important;
  color: #202929 !important;
  padding: 24px 26px 10px !important;
}
.bhp-modal-header::after {
  display: none !important;
}
.bhp-modal-header h2 {
  color: #202929 !important;
  font-size: 20px !important;
  font-weight: 600 !important;
  letter-spacing: -0.015em !important;
  line-height: 1.2 !important;
}
.bhp-modal-header p {
  color: #5f6d6b !important;
  font-size: 12.5px !important;
  font-weight: 400 !important;
  margin-top: 5px !important;
  line-height: 1.5 !important;
}
.bhp-modal-close {
  width: 42px !important;
  height: 42px !important;
  border-radius: 50% !important;
  background: rgba(255, 255, 255, 0.5) !important;
  border: 1px solid rgba(255, 255, 255, 0.72) !important;
  color: #202929 !important;
  box-shadow: 0 4px 12px rgba(19, 37, 41, 0.1), inset 0 1px 0 rgba(255, 255, 255, 0.85) !important;
  backdrop-filter: blur(12px) saturate(140%) !important;
  -webkit-backdrop-filter: blur(12px) saturate(140%) !important;
  transition: transform 0.42s cubic-bezier(0.2, 1.35, 0.3, 1), background-color 0.2s ease, border-color 0.2s ease !important;
}
.bhp-modal-close:hover {
  background: rgba(255, 255, 255, 0.82) !important;
  color: #202929 !important;
  transform: none !important;
}
.bhp-modal-close:active {
  transform: scale(0.96) !important;
  transition-duration: 0.11s !important;
}
.bhp-modal-body {
  background: transparent !important;
  padding: 10px 26px 8px !important;
}
.bhp-modal-footer {
  background: transparent !important;
  border-top: 1px solid rgba(32, 41, 41, 0.08) !important;
  padding: 16px 26px 24px !important;
  gap: 12px !important;
}
.bhp-modal-footer .bhp-btn {
  min-height: 44px !important;
  padding: 11px 22px !important;
  border-radius: 999px !important;
  box-shadow: 0 4px 14px rgba(19, 37, 41, 0.08), inset 0 1px 0 rgba(255, 255, 255, 0.8) !important;
}
.bhp-modal-footer .bhp-btn-primary {
  box-shadow: 0 8px 24px rgba(19, 37, 41, 0.24), inset 0 1px 0 rgba(255, 255, 255, 0.32) !important;
}
.bhp-tabs {
  background: rgba(239, 245, 242, 0.72) !important;
  border: 1px solid rgba(255, 255, 255, 0.68) !important;
  border-radius: 28px !important;
  box-shadow: 0 8px 24px rgba(19, 37, 41, 0.1), inset 0 1px 0 rgba(255, 255, 255, 0.8) !important;
  backdrop-filter: blur(18px) saturate(150%) !important;
  -webkit-backdrop-filter: blur(18px) saturate(150%) !important;
}
.settings-tab {
  border-radius: 999px !important;
  background: transparent !important;
  color: #3f4d4c !important;
  font-weight: 500 !important;
  border: 1px solid transparent !important;
  box-shadow: none !important;
  transition: transform 0.42s cubic-bezier(0.2, 1.35, 0.3, 1), background-color 0.2s ease, color 0.2s ease, box-shadow 0.2s ease, border-color 0.2s ease !important;
}
.settings-tab:hover {
  background: rgba(255, 255, 255, 0.4) !important;
  color: #202929 !important;
  box-shadow: none !important;
}
.settings-tab.active {
  background: rgba(252, 252, 250, 0.94) !important;
  color: #202929 !important;
  border: 1px solid rgba(255, 255, 255, 0.85) !important;
  box-shadow: 0 4px 12px rgba(19, 37, 41, 0.1), inset 0 1px 0 rgba(255, 255, 255, 0.92) !important;
  font-weight: 600 !important;
}
.settings-tab:active {
  transform: scale(0.96) !important;
  transition-duration: 0.11s !important;
}
.setting-item {
  background: #FCFCFA !important;
  border: 1px solid rgba(32, 41, 41, 0.07) !important;
  border-radius: 24px !important;
  padding: 22px !important;
  margin-bottom: 20px !important;
  box-shadow: 0 8px 24px rgba(19, 37, 41, 0.08) !important;
  transition: box-shadow 0.2s ease, border-color 0.2s ease !important;
}
.setting-item:hover {
  border-color: rgba(32, 41, 41, 0.11) !important;
  box-shadow: 0 10px 28px rgba(19, 37, 41, 0.1) !important;
}
.setting-item-title {
  font-size: 15px !important;
  font-weight: 600 !important;
  color: #202929 !important;
  margin-bottom: 5px !important;
  letter-spacing: -0.005em !important;
}
.setting-item-desc {
  color: #5f6d6b !important;
  font-size: 12.5px !important;
  line-height: 1.55 !important;
}
.setting-item-head {
  gap: 16px !important;
}

/* 简历中心 */
.bhp-resume-center {
  gap: 16px !important;
  margin-top: 18px !important;
}
.bhp-resume-file-info {
  color: #5f6d6b !important;
  font-size: 12px !important;
}
.bhp-resume-library {
  gap: 12px !important;
}
.bhp-resume-empty {
  background: #F3F2ED !important;
  border: 1px dashed rgba(32, 41, 41, 0.16) !important;
  border-radius: 18px !important;
  color: #5f6d6b !important;
  box-shadow: none !important;
  padding: 16px !important;
}
.bhp-resume-card {
  background: #F3F2ED !important;
  border: 1px solid rgba(32, 41, 41, 0.08) !important;
  border-radius: 20px !important;
  padding: 14px 16px !important;
  box-shadow: none !important;
  transition: border-color 0.2s ease, box-shadow 0.2s ease, background-color 0.2s ease !important;
}
.bhp-resume-card:hover {
  border-color: rgba(85, 123, 121, 0.3) !important;
  box-shadow: 0 6px 16px rgba(19, 37, 41, 0.08) !important;
}
.bhp-resume-card.is-selected {
  background: #FCFCFA !important;
  border-color: #557B79 !important;
  box-shadow: 0 0 0 2px rgba(85, 123, 121, 0.26), 0 8px 20px rgba(19, 37, 41, 0.1) !important;
}
.bhp-resume-card-name {
  font-weight: 500 !important;
  color: #202929 !important;
}
.bhp-resume-card-meta {
  color: #5f6d6b !important;
}
.bhp-resume-card-actions {
  gap: 8px !important;
}
.bhp-resume-card-actions .bhp-btn {
  min-height: 34px !important;
  padding: 6px 13px !important;
  font-size: 11.5px !important;
}
.bhp-resume-badge {
  background: #E4EFEB !important;
  color: #25414A !important;
  border: 1px solid rgba(85, 123, 121, 0.15) !important;
  border-radius: 999px !important;
  box-shadow: none !important;
  font-weight: 500 !important;
  font-size: 10px !important;
  padding: 3px 9px !important;
  letter-spacing: 0.02em !important;
}
.bhp-resume-badge.is-ai {
  background: #E4EFEB !important;
  color: #3d6660 !important;
  border-color: rgba(85, 123, 121, 0.25) !important;
}
.bhp-resume-badge.is-default {
  background: #25414A !important;
  color: #ffffff !important;
  border-color: transparent !important;
}
.bhp-resume-badge.is-warn {
  background: #F3F2ED !important;
  color: #5f6d6b !important;
  border-color: rgba(32, 41, 41, 0.12) !important;
}
.bhp-resume-analysis {
  background: #F3F2ED !important;
  border: 1px solid rgba(32, 41, 41, 0.07) !important;
  border-radius: 20px !important;
  padding: 18px !important;
  color: #33413f !important;
  box-shadow: none !important;
}
.bhp-resume-analysis-title {
  color: #202929 !important;
  font-weight: 600 !important;
  font-size: 14px !important;
  margin-bottom: 10px !important;
}
.bhp-resume-profile-row {
  margin-top: 8px !important;
}
.bhp-resume-profile-label {
  color: #202929 !important;
  font-weight: 500 !important;
}
.bhp-resume-chips {
  gap: 8px !important;
  margin-top: 8px !important;
}
.bhp-chip {
  background: #E4EFEB !important;
  color: #25414A !important;
  border: 1px solid rgba(85, 123, 121, 0.16) !important;
  border-radius: 999px !important;
  box-shadow: none !important;
  font-weight: 500 !important;
  font-size: 11px !important;
  padding: 4px 11px !important;
}
.bhp-resume-list {
  margin-top: 6px !important;
  padding-left: 18px !important;
  gap: 4px !important;
}
.bhp-resume-analysis-empty {
  color: #5f6d6b !important;
}
.bhp-resume-raw-toggle {
  color: #557B79 !important;
  font-weight: 500 !important;
  font-size: 12px !important;
  margin-top: 12px !important;
}
.bhp-resume-raw-text {
  background: #FCFCFA !important;
  border: 1px solid rgba(32, 41, 41, 0.08) !important;
  border-radius: 14px !important;
  box-shadow: none !important;
  color: #33413f !important;
  padding: 12px !important;
}
.bhp-ai-greeting {
  margin-top: 18px !important;
  padding-top: 18px !important;
  gap: 14px !important;
}
.bhp-ai-greeting::before {
  height: 1px !important;
  background: rgba(32, 41, 41, 0.08) !important;
  box-shadow: none !important;
}
.bhp-ai-greeting-title {
  font-size: 14px !important;
  font-weight: 600 !important;
  color: #202929 !important;
}
.bhp-ai-greeting-desc {
  color: #5f6d6b !important;
  font-size: 12px !important;
  line-height: 1.5 !important;
  margin-top: 3px !important;
}
#ai-test-status,
#greet-preview-status {
  color: #5f6d6b !important;
  font-size: 12px !important;
}
#ai-test-status.is-success,
#greet-preview-status.is-success {
  color: #3d6660 !important;
}
#ai-test-status.is-error,
#greet-preview-status.is-error {
  color: #8c3b32 !important;
}
.bhp-greetings {
  margin-top: 16px !important;
}
.bhp-greetings-list {
  background: #F3F2ED !important;
  border: 1px solid rgba(32, 41, 41, 0.07) !important;
  border-radius: 18px !important;
  padding: 12px !important;
  gap: 10px !important;
  margin-bottom: 14px !important;
  box-shadow: none !important;
  scrollbar-color: rgba(32, 41, 41, 0.25) transparent !important;
}
.bhp-greeting-item {
  background: #FCFCFA !important;
  border: 1px solid rgba(32, 41, 41, 0.07) !important;
  border-radius: 14px !important;
  padding: 9px 10px !important;
  gap: 10px !important;
  box-shadow: none !important;
}
.bhp-greeting-index {
  color: #5f6d6b !important;
  font-weight: 500 !important;
  font-size: 11.5px !important;
}
.greeting-input,
.bhp-greeting-input {
  background: #F3F2ED !important;
  border: 1px solid rgba(32, 41, 41, 0.08) !important;
  border-radius: 12px !important;
  min-height: 36px !important;
  padding: 8px 12px !important;
  box-shadow: none !important;
  font-size: 12px !important;
}
.bhp-greetings-empty {
  color: #5f6d6b !important;
}
.bhp-resume-item {
  background: #F3F2ED !important;
  border: 1px solid rgba(32, 41, 41, 0.07) !important;
  border-radius: 14px !important;
  box-shadow: none !important;
  padding: 10px 12px !important;
}
.bhp-resume-name,
.bhp-file-info {
  color: #3c4a4a !important;
}

/* 招聘者状态下拉：玻璃菜单 */
#recruiter-status-select .select-header {
  background: #F3F2ED !important;
  border: 1px solid rgba(32, 41, 41, 0.1) !important;
  border-radius: 999px !important;
  min-height: 44px !important;
  padding: 11px 16px !important;
  box-shadow: none !important;
}
#recruiter-status-select .select-header:hover {
  border-color: rgba(32, 41, 41, 0.18) !important;
  box-shadow: none !important;
}
#recruiter-status-select .select-value {
  color: #202929 !important;
}
#recruiter-status-select .select-clear {
  color: #5f6d6b !important;
}
#recruiter-status-select .select-clear:hover {
  color: #7d3f37 !important;
  background: #E4EFEB !important;
  box-shadow: none !important;
}
#recruiter-status-select .select-options {
  background: rgba(239, 245, 242, 0.95) !important;
  border: 1px solid rgba(255, 255, 255, 0.72) !important;
  border-radius: 24px !important;
  padding: 10px !important;
  box-shadow: 0 16px 40px rgba(19, 37, 41, 0.18), inset 0 1px 0 rgba(255, 255, 255, 0.8) !important;
  backdrop-filter: blur(20px) saturate(150%) !important;
  -webkit-backdrop-filter: blur(20px) saturate(150%) !important;
  scrollbar-color: rgba(32, 41, 41, 0.25) transparent !important;
}
#recruiter-status-select .select-option {
  border-radius: 999px !important;
  color: #3c4a4a !important;
  min-height: 40px !important;
  padding: 10px 14px !important;
}
#recruiter-status-select .select-option:hover {
  background: rgba(255, 255, 255, 0.5) !important;
  color: #202929 !important;
  box-shadow: none !important;
}
#recruiter-status-select .select-option.selected {
  background: #FCFCFA !important;
  color: #202929 !important;
  font-weight: 600 !important;
  box-shadow: 0 3px 10px rgba(19, 37, 41, 0.08) !important;
}
#recruiter-status-select .check-icon {
  color: #557B79 !important;
  font-weight: 600 !important;
}

/* ---------- 激活弹窗（纸张旁白 + 实色方案卡） ---------- */
.bhp-activation-body {
  background: transparent !important;
  padding: 10px 26px 26px !important;
}
.bhp-vip-badge {
  background: #E4EFEB !important;
  color: #25414A !important;
  border: 1px solid rgba(85, 123, 121, 0.2) !important;
  box-shadow: none !important;
  font-weight: 500 !important;
  font-size: 11px !important;
  letter-spacing: 0.025em !important;
  text-transform: uppercase !important;
  padding: 6px 14px !important;
}
.bhp-vip-title {
  color: #202929 !important;
  font-weight: 600 !important;
  font-size: 20px !important;
  letter-spacing: -0.01em !important;
  margin: 14px 0 20px !important;
}
.bhp-plan-grid {
  gap: 18px !important;
  padding-top: 14px !important;
  margin-bottom: 22px !important;
}
.bhp-plan-card,
.bhp-plan-card.is-featured {
  background: #FCFCFA !important;
  border: 1px solid rgba(32, 41, 41, 0.07) !important;
  border-radius: 24px !important;
  box-shadow: 0 8px 24px rgba(19, 37, 41, 0.08) !important;
  padding: 20px 12px 16px !important;
}
.bhp-plan-card.is-featured {
  border-color: rgba(85, 123, 121, 0.42) !important;
  box-shadow: 0 10px 28px rgba(19, 37, 41, 0.12), 0 0 0 2px rgba(85, 123, 121, 0.14) !important;
}
.bhp-plan-tag {
  background: #E4EFEB !important;
  color: #25414A !important;
  border: 1px solid rgba(85, 123, 121, 0.16) !important;
  box-shadow: none !important;
  font-weight: 500 !important;
  letter-spacing: 0.025em !important;
  text-transform: uppercase !important;
  font-size: 10px !important;
  padding: 4px 11px !important;
}
.bhp-plan-card.is-featured .bhp-plan-tag {
  background: #25414A !important;
  color: #ffffff !important;
  border-color: transparent !important;
  box-shadow: none !important;
}
.bhp-plan-name {
  color: #3c4a4a !important;
  font-weight: 500 !important;
}
.bhp-plan-price {
  color: #202929 !important;
  font-weight: 600 !important;
  font-size: 28px !important;
}
.bhp-plan-price span {
  color: #6b7a79 !important;
}
.bhp-plan-note {
  color: #5f6d6b !important;
  font-size: 11.5px !important;
}
.bhp-plan-btn {
  border-radius: 999px !important;
  min-height: 42px !important;
  font-weight: 500 !important;
  box-shadow: none !important;
  transition: transform 0.42s cubic-bezier(0.2, 1.35, 0.3, 1), box-shadow 0.2s ease, background-color 0.2s ease, border-color 0.2s ease !important;
}
.bhp-plan-btn-soft {
  background: #F3F2ED !important;
  color: #25414A !important;
  border: 1px solid rgba(32, 41, 41, 0.1) !important;
}
.bhp-plan-btn-soft:hover {
  background: #ffffff !important;
  color: #202929 !important;
  border-color: rgba(85, 123, 121, 0.3) !important;
  box-shadow: 0 4px 12px rgba(19, 37, 41, 0.08) !important;
}
.bhp-plan-btn-primary {
  background: linear-gradient(180deg, rgba(52, 88, 99, 0.97) 0%, #25414A 56%, #1f373f 100%) !important;
  color: #ffffff !important;
  border: 1px solid rgba(255, 255, 255, 0.16) !important;
  box-shadow: 0 6px 18px rgba(19, 37, 41, 0.22), inset 0 1px 0 rgba(255, 255, 255, 0.3) !important;
}
.bhp-plan-btn-primary:hover {
  background: linear-gradient(180deg, rgba(58, 97, 108, 0.98) 0%, #2a4752 56%, #23404a 100%) !important;
  color: #ffffff !important;
  box-shadow: 0 8px 22px rgba(19, 37, 41, 0.26), inset 0 1px 0 rgba(255, 255, 255, 0.38) !important;
}
.bhp-plan-btn:active {
  transform: scale(0.96) !important;
  transition-duration: 0.11s !important;
}
.bhp-activation-divider {
  color: #6b7a79 !important;
  font-weight: 500 !important;
  letter-spacing: 0.02em !important;
}
.bhp-activation-divider::before,
.bhp-activation-divider::after {
  height: 1px !important;
  background: rgba(32, 41, 41, 0.1) !important;
  box-shadow: none !important;
}
#activation-code-input {
  border-radius: 999px !important;
  padding: 13px 20px !important;
  letter-spacing: 0.08em !important;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace !important;
  text-align: center !important;
}
#activation-status {
  color: #5f6d6b !important;
  font-size: 12px !important;
}
#activation-status.is-error { color: #8c3b32 !important; }
#activation-status.is-success { color: #3d6660 !important; }
#activate-btn {
  border-radius: 999px !important;
  background: linear-gradient(180deg, rgba(52, 88, 99, 0.97) 0%, #25414A 56%, #1f373f 100%) !important;
  color: #ffffff !important;
  border: 1px solid rgba(255, 255, 255, 0.16) !important;
  box-shadow: 0 8px 24px rgba(19, 37, 41, 0.24), inset 0 1px 0 rgba(255, 255, 255, 0.32) !important;
}
#activate-btn:hover {
  background: linear-gradient(180deg, rgba(58, 97, 108, 0.98) 0%, #2a4752 56%, #23404a 100%) !important;
  color: #ffffff !important;
  box-shadow: 0 10px 28px rgba(19, 37, 41, 0.28), inset 0 1px 0 rgba(255, 255, 255, 0.4) !important;
}
.bhp-vip-link-row {
  color: #5f6d6b !important;
  font-size: 12px !important;
}

/* ---------- 投递数据可视化 ---------- */
.bhp-analytics {
  gap: 20px !important;
}
.bhp-analytics-title {
  color: #202929 !important;
  font-size: 18px !important;
  font-weight: 600 !important;
  letter-spacing: -0.015em !important;
}
.bhp-analytics-actions {
  gap: 8px !important;
}
.bhp-analytics-actions .bhp-btn {
  min-height: 36px !important;
  padding: 7px 14px !important;
  border-radius: 999px !important;
  background: #F3F2ED !important;
  border: 1px solid rgba(32, 41, 41, 0.1) !important;
  color: #25414A !important;
  box-shadow: none !important;
  font-weight: 500 !important;
  font-size: 12px !important;
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
}
.bhp-analytics-actions .bhp-btn:hover {
  background: #ffffff !important;
  border-color: rgba(85, 123, 121, 0.3) !important;
  color: #202929 !important;
  box-shadow: 0 4px 12px rgba(19, 37, 41, 0.08) !important;
}
.bhp-analytics-cards {
  gap: 12px !important;
}
.bhp-analytics-card {
  background: #FCFCFA !important;
  border: 1px solid rgba(32, 41, 41, 0.07) !important;
  border-radius: 20px !important;
  padding: 14px 6px 12px !important;
  box-shadow: 0 6px 18px rgba(19, 37, 41, 0.07) !important;
}
.bhp-analytics-card-value {
  color: #202929 !important;
  font-weight: 600 !important;
  font-size: 20px !important;
}
.bhp-analytics-card.is-primary .bhp-analytics-card-value { color: #25414A !important; }
.bhp-analytics-card.is-success .bhp-analytics-card-value { color: #3d6660 !important; }
.bhp-analytics-card.is-warning .bhp-analytics-card-value { color: #557B79 !important; }
.bhp-analytics-card.is-danger .bhp-analytics-card-value { color: #8c3b32 !important; }
.bhp-analytics-card-label {
  color: #5f6d6b !important;
  font-size: 10.5px !important;
  font-weight: 400 !important;
}
.bhp-analytics-section {
  background: #FCFCFA !important;
  border: 1px solid rgba(32, 41, 41, 0.07) !important;
  border-radius: 24px !important;
  padding: 20px !important;
  box-shadow: 0 8px 24px rgba(19, 37, 41, 0.08) !important;
}
.bhp-analytics-section-title {
  color: #202929 !important;
  font-weight: 600 !important;
  font-size: 14px !important;
  margin-bottom: 12px !important;
}
.bhp-analytics-section-sub {
  color: #6b7a79 !important;
  font-size: 11px !important;
}
.bhp-trend-chart {
  height: 142px !important;
  gap: 6px !important;
}
.bhp-trend-count,
.bhp-trend-label {
  color: #5f6d6b !important;
  font-size: 10px !important;
}
.bhp-trend-bar {
  background: linear-gradient(180deg, #557B79 0%, #25414A 100%) !important;
  border-radius: 999px 999px 4px 4px !important;
  box-shadow: none !important;
}
.bhp-trend-col.is-today .bhp-trend-bar {
  background: linear-gradient(180deg, #7fa7a3 0%, #557B79 100%) !important;
  box-shadow: none !important;
}
.bhp-trend-col.is-zero .bhp-trend-bar {
  background: #E4EFEB !important;
  box-shadow: none !important;
}
.bhp-trend-col.is-today .bhp-trend-label {
  color: #557B79 !important;
  font-weight: 600 !important;
}
.bhp-dist-list {
  gap: 11px !important;
}
.bhp-dist-name {
  color: #3c4a4a !important;
}
.bhp-dist-track {
  height: 10px !important;
  background: #F3F2ED !important;
  border: 1px solid rgba(32, 41, 41, 0.06) !important;
  border-radius: 999px !important;
  box-shadow: none !important;
}
.bhp-dist-fill,
.bhp-dist-row.is-1 .bhp-dist-fill { background: #25414A !important; opacity: 1 !important; box-shadow: none !important; }
.bhp-dist-row.is-2 .bhp-dist-fill { background: #557B79 !important; opacity: 1 !important; }
.bhp-dist-row.is-3 .bhp-dist-fill { background: #6f9693 !important; opacity: 1 !important; }
.bhp-dist-row.is-4 .bhp-dist-fill { background: #8fb0ad !important; opacity: 1 !important; }
.bhp-dist-row.is-5 .bhp-dist-fill { background: #a9c4c1 !important; opacity: 1 !important; }
.bhp-dist-row.is-6 .bhp-dist-fill { background: #c3d8d5 !important; opacity: 1 !important; }
.bhp-dist-count {
  color: #5f6d6b !important;
  font-size: 11px !important;
}
.bhp-analytics-footnote {
  color: #6b7a79 !important;
  font-size: 11.5px !important;
}
.bhp-analytics-empty {
  color: #5f6d6b !important;
  font-size: 12.5px !important;
  line-height: 1.6 !important;
}
.bhp-analytics-lock-title {
  color: #202929 !important;
  font-weight: 600 !important;
  font-size: 16px !important;
}
.bhp-analytics-lock-desc {
  color: #5f6d6b !important;
  font-size: 12.5px !important;
  line-height: 1.55 !important;
}
.bhp-analytics-lock-icon {
  width: 56px !important;
  height: 56px !important;
  border-radius: 22px !important;
  background: #F3F2ED !important;
  border: 1px solid rgba(32, 41, 41, 0.08) !important;
  box-shadow: none !important;
}
#analytics-activate-btn {
  border-radius: 999px !important;
  background: linear-gradient(180deg, rgba(52, 88, 99, 0.97) 0%, #25414A 56%, #1f373f 100%) !important;
  color: #ffffff !important;
  box-shadow: 0 8px 24px rgba(19, 37, 41, 0.24), inset 0 1px 0 rgba(255, 255, 255, 0.32) !important;
}

/* ---------- 评论 / 空状态 ---------- */
.bhp-comment-empty-icon {
  background: #E4EFEB !important;
  color: #25414A !important;
  border-radius: 50% !important;
  box-shadow: none !important;
}
.bhp-comment-empty-title {
  color: #202929 !important;
  font-weight: 600 !important;
}
.bhp-comment-empty-desc,
.bhp-comments-empty,
.bhp-comments-loading {
  color: #5f6d6b !important;
}
.bhp-comments-company {
  border-bottom: 1px solid rgba(32, 41, 41, 0.08) !important;
  color: #202929 !important;
  font-weight: 600 !important;
}
.bhp-comments-company::before {
  background: #557B79 !important;
}
.bhp-comment-card {
  background: #FCFCFA !important;
  border: 1px solid rgba(32, 41, 41, 0.07) !important;
  border-radius: 20px !important;
  box-shadow: 0 6px 16px rgba(19, 37, 41, 0.06) !important;
}
.bhp-comment-card:hover {
  border-color: rgba(32, 41, 41, 0.12) !important;
  box-shadow: 0 8px 20px rgba(19, 37, 41, 0.09) !important;
}
.bhp-comment-text {
  color: #33413f !important;
}
.bhp-comment-meta {
  color: #6b7a79 !important;
}
.bhp-comment-meta .who {
  color: #3c4a4a !important;
  font-weight: 500 !important;
}
.bhp-comment-meta .avatar {
  background: #E4EFEB !important;
  color: #25414A !important;
  box-shadow: none !important;
  font-weight: 500 !important;
}
.bhp-comment-form {
  background: transparent !important;
  border-top: 1px solid rgba(32, 41, 41, 0.08) !important;
  padding: 14px 6px 4px !important;
  gap: 10px !important;
}
.bhp-comment-input {
  border-radius: 999px !important;
  min-height: 42px !important;
  padding: 10px 16px !important;
  font-size: 12px !important;
}
.bhp-comment-submit {
  background: #25414A !important;
  color: #ffffff !important;
  border: 1px solid rgba(255, 255, 255, 0.16) !important;
  border-radius: 999px !important;
  min-height: 42px !important;
  padding: 10px 18px !important;
  font-weight: 500 !important;
  box-shadow: 0 6px 16px rgba(19, 37, 41, 0.2), inset 0 1px 0 rgba(255, 255, 255, 0.3) !important;
}
.bhp-comment-submit:hover {
  background: #2c4c57 !important;
  color: #ffffff !important;
  box-shadow: 0 8px 20px rgba(19, 37, 41, 0.24), inset 0 1px 0 rgba(255, 255, 255, 0.36) !important;
}

/* ---------- 迷你悬浮玻璃图标 / Toast ---------- */
.bhp-mini-icon {
  width: 56px !important;
  height: 56px !important;
  border-radius: 50% !important;
  background: rgba(239, 245, 242, 0.78) !important;
  color: #25414A !important;
  border: 1px solid rgba(255, 255, 255, 0.72) !important;
  box-shadow: 0 8px 24px rgba(19, 37, 41, 0.2), inset 0 1px 0 rgba(255, 255, 255, 0.82) !important;
  backdrop-filter: blur(18px) saturate(150%) !important;
  -webkit-backdrop-filter: blur(18px) saturate(150%) !important;
  transition: transform 0.42s cubic-bezier(0.2, 1.35, 0.3, 1), box-shadow 0.2s ease, background-color 0.2s ease !important;
}
.bhp-mini-icon:hover {
  background: rgba(252, 252, 250, 0.9) !important;
  transform: none !important;
  box-shadow: 0 10px 28px rgba(19, 37, 41, 0.24), inset 0 1px 0 rgba(255, 255, 255, 0.9) !important;
}
.bhp-mini-icon:active {
  transform: scale(0.96) !important;
  transition-duration: 0.11s !important;
}
.bhp-toast {
  background: rgba(239, 245, 242, 0.9) !important;
  border: 1px solid rgba(255, 255, 255, 0.72) !important;
  border-radius: 999px !important;
  color: #202929 !important;
  box-shadow: 0 8px 24px rgba(19, 37, 41, 0.16), inset 0 1px 0 rgba(255, 255, 255, 0.82) !important;
  backdrop-filter: blur(18px) saturate(150%) !important;
  -webkit-backdrop-filter: blur(18px) saturate(150%) !important;
  font-weight: 500 !important;
  font-size: 13px !important;
  padding: 12px 18px !important;
}
.bhp-toast-icon {
  background: #E4EFEB !important;
  color: #25414A !important;
  border: none !important;
  border-radius: 50% !important;
  box-shadow: none !important;
  font-weight: 500 !important;
}
.bhp-toast-error .bhp-toast-icon {
  color: #8c3b32 !important;
}
.bhp-toast-info .bhp-toast-icon {
  color: #557B79 !important;
}

/* ---------- 欢迎弹窗（纸张旁白 + 深海场景头图 + 实色卡片） ---------- */
#letter-overlay.bhp-welcome-overlay {
  background: rgba(37, 65, 74, 0.42) !important;
  backdrop-filter: blur(8px) !important;
  -webkit-backdrop-filter: blur(8px) !important;
}
.bhp-welcome {
  background: rgba(243, 242, 237, 0.95) !important;
  border: 1px solid rgba(255, 255, 255, 0.65) !important;
  border-radius: 28px !important;
  box-shadow: 0 16px 40px rgba(19, 37, 41, 0.24), inset 0 1px 0 rgba(255, 255, 255, 0.8) !important;
  backdrop-filter: blur(24px) saturate(140%) !important;
  -webkit-backdrop-filter: blur(24px) saturate(140%) !important;
  scrollbar-color: rgba(32, 41, 41, 0.25) transparent !important;
}
.bhp-welcome-hero {
  background: #25414A !important;
  color: #ffffff !important;
  border-radius: 24px !important;
  margin: 10px 10px 0 !important;
  padding: 26px 26px 24px !important;
}
.bhp-welcome-logo {
  width: 48px !important;
  height: 48px !important;
  border-radius: 50% !important;
  background: rgba(255, 255, 255, 0.12) !important;
  color: #ffffff !important;
  border: 1px solid rgba(255, 255, 255, 0.25) !important;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.3) !important;
  backdrop-filter: blur(12px) !important;
  -webkit-backdrop-filter: blur(12px) !important;
}
.bhp-welcome-badge {
  background: rgba(255, 255, 255, 0.12) !important;
  color: rgba(255, 255, 255, 0.92) !important;
  border: 1px solid rgba(255, 255, 255, 0.22) !important;
  box-shadow: none !important;
  font-weight: 500 !important;
  letter-spacing: 0.025em !important;
  text-transform: uppercase !important;
  padding: 6px 13px !important;
  backdrop-filter: blur(10px) !important;
  -webkit-backdrop-filter: blur(10px) !important;
}
.bhp-welcome-hero h2 {
  color: #ffffff !important;
  font-weight: 600 !important;
  font-size: 28px !important;
  letter-spacing: -0.02em !important;
  line-height: 1.2 !important;
  margin: 16px 0 8px !important;
}
.bhp-welcome-hero p {
  color: rgba(255, 255, 255, 0.82) !important;
  font-size: 14px !important;
  font-weight: 400 !important;
  line-height: 1.55 !important;
  max-width: 460px !important;
}
.bhp-welcome-body {
  background: transparent !important;
  padding: 18px 24px 6px !important;
}
.bhp-welcome-grid {
  gap: 14px !important;
}
.bhp-welcome-feature {
  background: #FCFCFA !important;
  border: 1px solid rgba(32, 41, 41, 0.07) !important;
  border-radius: 22px !important;
  box-shadow: 0 6px 18px rgba(19, 37, 41, 0.07) !important;
  padding: 16px 18px !important;
}
.bhp-welcome-feature .ico {
  width: 46px !important;
  height: 46px !important;
  border-radius: 50% !important;
  background: #E4EFEB !important;
  color: #25414A !important;
  box-shadow: none !important;
  font-weight: 500 !important;
  font-size: 16px !important;
}
.bhp-welcome-feature h4 {
  color: #202929 !important;
  font-weight: 600 !important;
  font-size: 14px !important;
  margin-bottom: 3px !important;
}
.bhp-welcome-feature p {
  color: #5f6d6b !important;
  font-size: 12.5px !important;
  line-height: 1.5 !important;
}
.bhp-welcome-tip {
  background: #E4EFEB !important;
  border: 1px solid rgba(85, 123, 121, 0.14) !important;
  border-radius: 18px !important;
  color: #2c4746 !important;
  box-shadow: none !important;
  margin-top: 16px !important;
  padding: 14px 16px !important;
  font-size: 12.5px !important;
  line-height: 1.55 !important;
}
.bhp-welcome-footer {
  background: transparent !important;
  border-top: 1px solid rgba(32, 41, 41, 0.08) !important;
  padding: 16px 24px 22px !important;
}
.bhp-welcome-footer-note {
  color: #5f6d6b !important;
  font-size: 12px !important;
}
.bhp-welcome-footer .bhp-btn {
  border-radius: 999px !important;
  min-height: 44px !important;
  background: linear-gradient(180deg, rgba(52, 88, 99, 0.97) 0%, #25414A 56%, #1f373f 100%) !important;
  color: #ffffff !important;
  border: 1px solid rgba(255, 255, 255, 0.16) !important;
  box-shadow: 0 8px 24px rgba(19, 37, 41, 0.24), inset 0 1px 0 rgba(255, 255, 255, 0.32) !important;
  font-weight: 500 !important;
  width: auto !important;
}
.bhp-welcome-footer .bhp-btn:hover {
  background: linear-gradient(180deg, rgba(58, 97, 108, 0.98) 0%, #2a4752 56%, #23404a 100%) !important;
  color: #ffffff !important;
  box-shadow: 0 10px 28px rgba(19, 37, 41, 0.28), inset 0 1px 0 rgba(255, 255, 255, 0.4) !important;
}

/* ---------- 新手引导（着色玻璃浮层） ---------- */
#guide-overlay.bhp-guide-overlay {
  background: rgba(37, 65, 74, 0.35) !important;
}
#guide-tooltip.bhp-guide-tooltip {
  background: rgba(239, 245, 242, 0.9) !important;
  border: 1px solid rgba(255, 255, 255, 0.68) !important;
  border-radius: 28px !important;
  box-shadow: 0 16px 40px rgba(19, 37, 41, 0.2), inset 0 1px 0 rgba(255, 255, 255, 0.82) !important;
  backdrop-filter: blur(22px) saturate(150%) !important;
  -webkit-backdrop-filter: blur(22px) saturate(150%) !important;
  color: #202929 !important;
  overflow: hidden;
}
.bhp-guide-head {
  background: transparent !important;
  color: #202929 !important;
  border-radius: 28px 28px 0 0 !important;
  padding: 18px 20px 8px !important;
}
.bhp-guide-title {
  color: #25414A !important;
  font-weight: 600 !important;
  font-size: 15px !important;
}
.bhp-guide-step {
  color: #5f6d6b !important;
  font-size: 11px !important;
}
.bhp-guide-body {
  color: #33413f !important;
  font-size: 13px !important;
  line-height: 1.55 !important;
  padding: 8px 20px 14px !important;
}
.bhp-guide-body .highlight {
  color: #25414A !important;
  font-weight: 600 !important;
}
.bhp-guide-body .warning {
  color: #8c3b32 !important;
  font-weight: 500 !important;
}
.bhp-guide-actions {
  background: transparent !important;
  border-top: 1px solid rgba(32, 41, 41, 0.08) !important;
  padding: 12px 20px 18px !important;
  gap: 10px !important;
}
.bhp-guide-btn {
  background: rgba(252, 252, 250, 0.82) !important;
  color: #202929 !important;
  border: 1px solid rgba(32, 41, 41, 0.1) !important;
  border-radius: 999px !important;
  min-height: 40px !important;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.8), 0 4px 12px rgba(19, 37, 41, 0.08) !important;
  font-weight: 500 !important;
  font-size: 12.5px !important;
  transition: transform 0.42s cubic-bezier(0.2, 1.35, 0.3, 1), box-shadow 0.2s ease, background-color 0.2s ease, border-color 0.2s ease !important;
}
.bhp-guide-btn:hover {
  background: #ffffff !important;
  color: #25414A !important;
  border-color: rgba(85, 123, 121, 0.3) !important;
  box-shadow: 0 6px 16px rgba(19, 37, 41, 0.12), inset 0 1px 0 rgba(255, 255, 255, 0.9) !important;
}
.bhp-guide-btn:active {
  transform: scale(0.96) !important;
  transition-duration: 0.11s !important;
}
.bhp-guide-btn-primary {
  background: #25414A !important;
  color: #ffffff !important;
  border: 1px solid rgba(255, 255, 255, 0.16) !important;
  box-shadow: 0 6px 18px rgba(19, 37, 41, 0.22), inset 0 1px 0 rgba(255, 255, 255, 0.3) !important;
}
.bhp-guide-btn-primary:hover {
  background: #2c4c57 !important;
  color: #ffffff !important;
  box-shadow: 0 8px 22px rgba(19, 37, 41, 0.26), inset 0 1px 0 rgba(255, 255, 255, 0.36) !important;
}
.guide-highlight {
  background: transparent !important;
  border-radius: 18px !important;
  box-shadow: 0 0 0 2px #557B79, 0 8px 24px rgba(19, 37, 41, 0.18) !important;
}

/* 滚动条统一为纸张上的浅墨色 */
#boss-pro-panel::-webkit-scrollbar-thumb,
.bhp-modal-body::-webkit-scrollbar-thumb,
#pro-log::-webkit-scrollbar-thumb,
.bhp-comments::-webkit-scrollbar-thumb,
.bhp-greetings-list::-webkit-scrollbar-thumb,
#recruiter-status-select .select-options::-webkit-scrollbar-thumb,
.bhp-welcome::-webkit-scrollbar-thumb {
  background: rgba(32, 41, 41, 0.24) !important;
  border-radius: 999px !important;
}

/* 支持 SVG 位移折射的浏览器：为玻璃控件启用真实边缘弯折 */
@supports (backdrop-filter: url(#bhp-liquid-glass-refract)) {
  #boss-pro-panel .bhp-panel-top,
  .bhp-icon-btn,
  #boss-settings-dialog .bhp-tabs,
  .bhp-toast,
  #boss-mini-icon,
  #guide-tooltip.bhp-guide-tooltip {
    backdrop-filter: url(#bhp-liquid-glass-refract) blur(8px) saturate(150%) !important;
    -webkit-backdrop-filter: blur(18px) saturate(150%) !important;
  }
}

/* 减少透明度偏好：退回不透明着色表面，保证可读性 */
@media (prefers-reduced-transparency: reduce) {
  #boss-pro-panel .bhp-panel-top,
  .bhp-icon-btn,
  #boss-settings-dialog .bhp-tabs,
  .bhp-toast,
  #boss-mini-icon,
  #guide-tooltip.bhp-guide-tooltip,
  #boss-pro-panel .bhp-footer,
  #recruiter-status-select .select-options {
    backdrop-filter: none !important;
    -webkit-backdrop-filter: none !important;
    background: #E4EFEB !important;
  }
  .bhp-modal,
  #boss-settings-dialog,
  #boss-activation-dialog,
  .bhp-welcome {
    backdrop-filter: none !important;
    -webkit-backdrop-filter: none !important;
    background: #F3F2ED !important;
  }
}

@media (prefers-reduced-motion: reduce) {
  .bhp-btn,
  .boss-btn,
  .bhp-icon-btn,
  .bhp-modal-close,
  .settings-tab,
  .bhp-plan-btn,
  .bhp-guide-btn,
  .bhp-mini-icon,
  .bhp-welcome-footer .bhp-btn {
    transition-duration: 0.001ms !important;
    transform: none !important;
  }
}

/* 主行动按钮 / 图表渐变（提高优先级，避免被作用域重置规则移除） */
#boss-pro-panel .bhp-btn-primary,
#boss-pro-panel .boss-btn.bhp-btn-primary,
#boss-settings-dialog .bhp-btn-primary,
#boss-settings-dialog .boss-btn.bhp-btn-primary,
#boss-activation-dialog .bhp-btn-primary,
#boss-activation-dialog .bhp-plan-btn-primary,
#boss-activation-dialog #activate-btn,
#boss-settings-dialog #analytics-activate-btn,
#letter-overlay .bhp-welcome-footer .bhp-btn,
#guide-tooltip .bhp-guide-btn-primary {
  background-color: #25414A !important;
  background-image: linear-gradient(180deg, rgba(52, 88, 99, 0.97) 0%, #25414A 56%, #1f373f 100%) !important;
  color: #ffffff !important;
  border-color: rgba(255, 255, 255, 0.16) !important;
}
#boss-pro-panel .bhp-btn-primary:hover,
#boss-pro-panel .boss-btn.bhp-btn-primary:hover,
#boss-settings-dialog .bhp-btn-primary:hover,
#boss-settings-dialog .boss-btn.bhp-btn-primary:hover,
#boss-activation-dialog .bhp-btn-primary:hover,
#boss-activation-dialog .bhp-plan-btn-primary:hover,
#boss-activation-dialog #activate-btn:hover,
#boss-settings-dialog #analytics-activate-btn:hover,
#letter-overlay .bhp-welcome-footer .bhp-btn:hover,
#guide-tooltip .bhp-guide-btn-primary:hover {
  background-color: #2a4752 !important;
  background-image: linear-gradient(180deg, rgba(58, 97, 108, 0.98) 0%, #2a4752 56%, #23404a 100%) !important;
  color: #ffffff !important;
  border-color: rgba(255, 255, 255, 0.26) !important;
}
#boss-pro-panel .boss-btn.is-running,
#boss-pro-panel .bhp-btn.is-running {
  background-color: #456f6d !important;
  background-image: linear-gradient(180deg, #5c8381 0%, #3f6462 100%) !important;
  color: #ffffff !important;
  border-color: rgba(255, 255, 255, 0.18) !important;
}
#boss-pro-panel .boss-btn.is-running:hover,
#boss-pro-panel .bhp-btn.is-running:hover {
  background-color: #4c7876 !important;
  background-image: linear-gradient(180deg, #648d8b 0%, #456f6d 100%) !important;
  color: #ffffff !important;
}
#boss-settings-dialog .bhp-trend-bar {
  background-color: #25414A !important;
  background-image: linear-gradient(180deg, #557B79 0%, #25414A 100%) !important;
}
#boss-settings-dialog .bhp-trend-col.is-today .bhp-trend-bar {
  background-color: #557B79 !important;
  background-image: linear-gradient(180deg, #7fa7a3 0%, #557B79 100%) !important;
}
#boss-settings-dialog .bhp-trend-col.is-zero .bhp-trend-bar {
  background-color: #E4EFEB !important;
  background-image: none !important;
}
#boss-pro-panel .bhp-panel-top {
  background-color: rgba(239, 245, 242, 0.62) !important;
  background-image: linear-gradient(180deg, rgba(255, 255, 255, 0.58) 0%, rgba(239, 245, 242, 0.66) 100%) !important;
}

/* ================================================================
   液态玻璃 Showcase 风格（深色冰川场景 + 清透液态玻璃）
   参考 StyleKit Liquid Glass Showcase：
   - 深蓝青场景背景，全部内容为悬浮玻璃表面
   - rgba(14,37,52,.24) 着色 + blur(5px) + 一像素定向高光
   - 白色文字，胶囊按钮 / 分段导航 / 28px 玻璃卡片
   ================================================================ */
#boss-pro-panel,
#boss-settings-dialog,
#boss-activation-dialog,
#boss-friend-links-dialog,
#letter-overlay .bhp-welcome,
#guide-tooltip.bhp-guide-tooltip,
#boss-mini-icon,
.bhp-toast-stack {
  --bhp-scene-bg:
    radial-gradient(115% 82% at 10% -8%, rgba(220, 244, 245, 0.55) 0%, rgba(132, 192, 200, 0.3) 28%, rgba(37, 78, 92, 0) 60%),
    radial-gradient(80% 62% at 96% 6%, rgba(150, 214, 218, 0.36) 0%, rgba(37, 78, 92, 0) 62%),
    linear-gradient(118deg, transparent 30%, rgba(220, 244, 245, 0.14) 40%, rgba(220, 244, 245, 0.03) 46%, transparent 55%),
    repeating-radial-gradient(circle at 83% 18%, rgba(255, 255, 255, 0.055) 0 1px, transparent 1px 36px),
    radial-gradient(85% 65% at 84% 104%, rgba(3, 14, 24, 0.9) 0%, rgba(10, 30, 42, 0) 68%),
    linear-gradient(158deg, #2a5a6d 0%, #183f50 36%, #0c2635 70%, #071924 100%);
  --bhp-glass-tint: rgba(14, 37, 52, 0.24);
  --bhp-glass-sheen:
    linear-gradient(180deg, rgba(255, 255, 255, 0.18) 0%, rgba(255, 255, 255, 0.04) 9%, transparent 28%),
    linear-gradient(0deg, rgba(255, 255, 255, 0.08) 0%, transparent 11%);
  --bhp-glass-edge:
    inset 0 0 0 1px rgba(255, 255, 255, 0.24),
    inset 0 1px 0 rgba(255, 255, 255, 0.66),
    inset 1px 0 0 rgba(255, 255, 255, 0.18),
    inset 0 -1px 0 rgba(255, 255, 255, 0.08);
  --bhp-glass-shadow:
    inset 0 0 0 1px rgba(255, 255, 255, 0.24),
    inset 0 1px 0 rgba(255, 255, 255, 0.66),
    inset 1px 0 0 rgba(255, 255, 255, 0.18),
    inset 0 -1px 0 rgba(255, 255, 255, 0.08),
    0 10px 28px -14px rgba(3, 14, 24, 0.62);
  --primary-color: #ffffff !important;
  --primary-rgb: 255, 255, 255 !important;
  --bhp-primary-2: #d9f3f2 !important;
  --bhp-text: rgba(255, 255, 255, 0.92);
  --bhp-text-2: rgba(255, 255, 255, 0.78);
  --bhp-text-3: rgba(255, 255, 255, 0.6);
  --bhp-border: rgba(255, 255, 255, 0.2);
  --bhp-surface: rgba(14, 37, 52, 0.24);
  --bhp-surface-2: rgba(14, 37, 52, 0.24);
  color: rgba(255, 255, 255, 0.92) !important;
}

/* 通用玻璃表面：卡片 / 日志 / 页脚 */
#boss-pro-panel .bhp-section,
#boss-pro-panel .bhp-stats,
#boss-pro-panel .bhp-panel-top,
#boss-pro-panel .bhp-footer,
#boss-pro-panel #pro-log,
#boss-settings-dialog .setting-item,
#boss-settings-dialog .bhp-analytics-card,
#boss-settings-dialog .bhp-analytics-section,
#boss-activation-dialog .bhp-plan-card,
#boss-activation-dialog .bhp-plan-card.is-featured,
#letter-overlay .bhp-welcome-feature,
#guide-tooltip.bhp-guide-tooltip {
  background-color: rgba(14, 37, 52, 0.24) !important;
  background-image: var(--bhp-glass-sheen) !important;
  border: 1px solid rgba(255, 255, 255, 0.24) !important;
  box-shadow: var(--bhp-glass-shadow) !important;
  backdrop-filter: blur(7px) saturate(160%) !important;
  -webkit-backdrop-filter: blur(7px) saturate(160%) !important;
  color: rgba(255, 255, 255, 0.92) !important;
}

/* ---------- 主面板：自带冰川场景的玻璃浮层 ---------- */
#boss-pro-panel.bhp-panel {
  background-color: #0f2b3a !important;
  background-image: var(--bhp-scene-bg) !important;
  background-attachment: local !important;
  border: 1px solid rgba(255, 255, 255, 0.22) !important;
  border-radius: 30px !important;
  padding: 14px !important;
  box-shadow: 0 28px 64px -20px rgba(3, 14, 24, 0.7), inset 0 1px 0 rgba(255, 255, 255, 0.25) !important;
  backdrop-filter: blur(18px) saturate(140%) !important;
  -webkit-backdrop-filter: blur(18px) saturate(140%) !important;
  color: rgba(255, 255, 255, 0.92) !important;
}
#boss-pro-panel .bhp-panel-top {
  background-color: rgba(14, 37, 52, 0.24) !important;
  background-image: var(--bhp-glass-sheen) !important;
  border: 1px solid rgba(255, 255, 255, 0.24) !important;
  box-shadow: var(--bhp-glass-shadow) !important;
  backdrop-filter: blur(5px) saturate(160%) !important;
  -webkit-backdrop-filter: blur(5px) saturate(160%) !important;
  color: #ffffff !important;
}
#boss-pro-panel .bhp-brand-icon {
  background: rgba(255, 255, 255, 0.14) !important;
  color: #ffffff !important;
  border: 1px solid rgba(255, 255, 255, 0.3) !important;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.6), inset 0 0 0 1px rgba(255, 255, 255, 0.12), 0 6px 16px -8px rgba(3, 14, 24, 0.6) !important;
  backdrop-filter: blur(6px) !important;
  -webkit-backdrop-filter: blur(6px) !important;
}
#boss-pro-panel .bhp-brand-title {
  color: #ffffff !important;
}
#boss-pro-panel .bhp-brand-accent {
  color: #e6f7f5 !important;
}
#boss-pro-panel .bhp-brand-sub {
  color: rgba(255, 255, 255, 0.7) !important;
}
.bhp-brand-ver {
  background: rgba(255, 255, 255, 0.14) !important;
  color: #ffffff !important;
  border: 1px solid rgba(255, 255, 255, 0.22) !important;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.3) !important;
}
.bhp-icon-btn {
  background-color: rgba(255, 255, 255, 0.1) !important;
  background-image: var(--bhp-glass-sheen) !important;
  border: 1px solid rgba(255, 255, 255, 0.24) !important;
  color: #ffffff !important;
  box-shadow: var(--bhp-glass-edge), 0 4px 12px -6px rgba(3, 14, 24, 0.55) !important;
  backdrop-filter: blur(5px) saturate(160%) !important;
  -webkit-backdrop-filter: blur(5px) saturate(160%) !important;
}
.bhp-icon-btn:hover {
  background-color: rgba(255, 255, 255, 0.2) !important;
  border-color: rgba(255, 255, 255, 0.44) !important;
  color: #ffffff !important;
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.26), inset 0 1px 0 rgba(255, 255, 255, 0.72), 0 6px 16px -6px rgba(3, 14, 24, 0.6) !important;
}
.bhp-icon-btn:active {
  transform: scale(0.96) !important;
  background-color: rgba(255, 255, 255, 0.16) !important;
}
.bhp-icon-btn.is-active,
.bhp-icon-btn.is-active:hover {
  background-color: rgba(255, 255, 255, 0.18) !important;
  border-color: rgba(255, 255, 255, 0.4) !important;
  color: #ffffff !important;
}

/* 面板内文字层级 */
.bhp-section-title,
.bhp-stats-title,
.bhp-console-title {
  color: rgba(255, 255, 255, 0.72) !important;
}
.bhp-section-badge {
  background-color: rgba(255, 255, 255, 0.12) !important;
  background-image: var(--bhp-glass-sheen) !important;
  color: #ffffff !important;
  border: 1px solid rgba(255, 255, 255, 0.24) !important;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.4), 0 3px 10px -6px rgba(3, 14, 24, 0.5) !important;
}
.bhp-field-label {
  color: rgba(255, 255, 255, 0.84) !important;
}
.bhp-field-hint {
  color: rgba(255, 255, 255, 0.62) !important;
}
.bhp-action-dock::before {
  background: linear-gradient(90deg, transparent, rgba(255, 255, 255, 0.24), transparent) !important;
}
.bhp-console-state {
  color: rgba(255, 255, 255, 0.64) !important;
}
.bhp-console-state i {
  background: #c8f0ec !important;
  box-shadow: 0 0 0 3px rgba(200, 240, 236, 0.18), 0 0 10px rgba(200, 240, 236, 0.6) !important;
}
#boss-pro-panel .bhp-stat {
  background-color: rgba(255, 255, 255, 0.08) !important;
  background-image: var(--bhp-glass-sheen) !important;
  border: 1px solid rgba(255, 255, 255, 0.16) !important;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.34) !important;
}
.bhp-stat.scanned { --stat-color: rgba(255, 255, 255, 0.94); }
.bhp-stat.matched { --stat-color: #e6f7f5; }
.bhp-stat.success { --stat-color: #c8f0ec; }
.bhp-stat.skipped { --stat-color: rgba(255, 255, 255, 0.58); }
.bhp-stat.failed { --stat-color: #ffd6cf; }
.bhp-stat-label {
  color: rgba(255, 255, 255, 0.62) !important;
}
#boss-pro-panel .bhp-stats-meta > div {
  background-color: rgba(255, 255, 255, 0.1) !important;
  background-image: var(--bhp-glass-sheen) !important;
  border: 1px solid rgba(255, 255, 255, 0.16) !important;
  color: rgba(255, 255, 255, 0.84) !important;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.3) !important;
}
#daily-apply-info::before,
#api-cache-info::before {
  background: #c8f0ec !important;
  box-shadow: 0 0 8px rgba(200, 240, 236, 0.5) !important;
}
#api-cache-info::before {
  background: #ffffff !important;
}
#daily-apply-info.is-limit {
  color: #ffd6cf !important;
}
#daily-apply-info.is-limit::before {
  background: #ffd6cf !important;
}
.bhp-dot {
  background: #c8f0ec !important;
  box-shadow: 0 0 0 3px rgba(200, 240, 236, 0.18) !important;
}
#boss-pro-panel .bhp-footer {
  background-color: rgba(14, 37, 52, 0.24) !important;
  background-image: var(--bhp-glass-sheen) !important;
  border: 1px solid rgba(255, 255, 255, 0.2) !important;
  color: rgba(255, 255, 255, 0.72) !important;
  box-shadow: var(--bhp-glass-edge), 0 6px 16px -10px rgba(3, 14, 24, 0.55) !important;
  backdrop-filter: blur(5px) saturate(160%) !important;
  -webkit-backdrop-filter: blur(5px) saturate(160%) !important;
}
.bhp-link-btn {
  color: #ffffff !important;
}
.bhp-link-btn:hover {
  background: rgba(255, 255, 255, 0.14) !important;
  color: #ffffff !important;
}

/* 日志玻璃控制台 */
#pro-log,
#pro-log.boss-joblist-log,
#pro-log.boss-chat-log {
  background-color: rgba(8, 24, 36, 0.34) !important;
  background-image: var(--bhp-glass-sheen) !important;
  border: 1px solid rgba(255, 255, 255, 0.2) !important;
  color: rgba(255, 255, 255, 0.82) !important;
  box-shadow: var(--bhp-glass-edge), inset 0 8px 22px -12px rgba(3, 14, 24, 0.55) !important;
  backdrop-filter: blur(5px) saturate(160%) !important;
  -webkit-backdrop-filter: blur(5px) saturate(160%) !important;
  scrollbar-color: rgba(255, 255, 255, 0.3) transparent !important;
}
#pro-log .log-item {
  color: rgba(255, 255, 255, 0.82) !important;
}
#pro-log .log-item:hover {
  background: rgba(255, 255, 255, 0.08) !important;
}
#pro-log .log-item.is-success {
  color: #c8f0ec !important;
  background: rgba(200, 240, 236, 0.1) !important;
}
#pro-log .log-item.is-error {
  color: #ffd6cf !important;
  background: rgba(255, 190, 180, 0.1) !important;
}
#pro-log .log-item.is-skip {
  color: rgba(255, 255, 255, 0.58) !important;
  background: transparent !important;
}
#pro-log .log-item.is-active {
  color: #ffffff !important;
  background: rgba(255, 255, 255, 0.12) !important;
}

/* ---------- 玻璃输入框 / 下拉 / 文本域 ---------- */
.bhp-input,
.bhp-select,
.bhp-textarea,
#activation-code-input,
.bhp-comment-input,
.greeting-input,
#greet-preview-input {
  background-color: rgba(14, 37, 52, 0.26) !important;
  background-image: linear-gradient(180deg, rgba(255, 255, 255, 0.1) 0%, rgba(255, 255, 255, 0.02) 14%, transparent 32%) !important;
  color: #ffffff !important;
  border: 1px solid rgba(255, 255, 255, 0.22) !important;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.16), inset 0 0 0 1px rgba(255, 255, 255, 0.05) !important;
  backdrop-filter: blur(5px) saturate(160%) !important;
  -webkit-backdrop-filter: blur(5px) saturate(160%) !important;
  color-scheme: dark !important;
}
.bhp-input::placeholder,
.bhp-textarea::placeholder {
  color: rgba(255, 255, 255, 0.54) !important;
}
.bhp-input:hover,
.bhp-select:hover,
.bhp-textarea:hover {
  background-color: rgba(20, 50, 64, 0.34) !important;
  border-color: rgba(255, 255, 255, 0.34) !important;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.22) !important;
}
.bhp-input:focus,
.bhp-select:focus,
.bhp-textarea:focus,
#greet-preview-input:focus,
.bhp-comment-input:focus,
#activation-code-input:focus {
  background-color: rgba(10, 30, 42, 0.42) !important;
  border-color: rgba(255, 255, 255, 0.62) !important;
  box-shadow: 0 0 0 2px rgba(190, 232, 232, 0.55), inset 0 1px 0 rgba(255, 255, 255, 0.24) !important;
}
.bhp-delay-sep,
.bhp-delay-unit {
  color: rgba(255, 255, 255, 0.62) !important;
}

/* ---------- 清透玻璃按钮（胶囊，按下压缩 + 回弹） ---------- */
.bhp-btn,
.boss-btn,
.bhp-guide-btn,
.bhp-plan-btn {
  background-color: rgba(255, 255, 255, 0.12) !important;
  background-image: var(--bhp-glass-sheen) !important;
  color: #ffffff !important;
  border: 1px solid rgba(255, 255, 255, 0.24) !important;
  box-shadow: var(--bhp-glass-shadow) !important;
  backdrop-filter: blur(5px) saturate(160%) !important;
  -webkit-backdrop-filter: blur(5px) saturate(160%) !important;
  text-shadow: none !important;
}
.bhp-btn:hover,
.boss-btn:hover,
.bhp-guide-btn:hover,
.bhp-plan-btn:hover {
  background-color: rgba(255, 255, 255, 0.2) !important;
  color: #ffffff !important;
  border-color: rgba(255, 255, 255, 0.44) !important;
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.26), inset 0 1px 0 rgba(255, 255, 255, 0.74), inset 0 -1px 0 rgba(255, 255, 255, 0.1), 0 10px 24px -12px rgba(3, 14, 24, 0.65) !important;
}
.bhp-btn:active,
.boss-btn:active,
.bhp-guide-btn:active,
.bhp-plan-btn:active {
  background-color: rgba(255, 255, 255, 0.16) !important;
  color: #ffffff !important;
}
.bhp-btn:disabled,
.boss-btn:disabled {
  background-color: rgba(255, 255, 255, 0.07) !important;
  color: rgba(255, 255, 255, 0.58) !important;
  border-color: rgba(255, 255, 255, 0.14) !important;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.16) !important;
}
.bhp-btn-ghost,
.bhp-btn-soft,
.bhp-plan-btn-soft,
.bhp-guide-btn {
  background-color: rgba(255, 255, 255, 0.08) !important;
  color: rgba(255, 255, 255, 0.92) !important;
  border: 1px solid rgba(255, 255, 255, 0.22) !important;
  box-shadow: var(--bhp-glass-edge), 0 6px 16px -10px rgba(3, 14, 24, 0.55) !important;
}
.bhp-btn-ghost:hover,
.bhp-btn-soft:hover,
.bhp-plan-btn-soft:hover,
.bhp-guide-btn:hover {
  background-color: rgba(255, 255, 255, 0.16) !important;
  color: #ffffff !important;
  border-color: rgba(255, 255, 255, 0.38) !important;
}
.bhp-btn-icon-danger,
.bhp-btn-danger-soft {
  background-color: rgba(255, 255, 255, 0.08) !important;
  background-image: var(--bhp-glass-sheen) !important;
  color: #ffd6cf !important;
  border: 1px solid rgba(255, 255, 255, 0.2) !important;
  box-shadow: var(--bhp-glass-edge), 0 4px 12px -8px rgba(3, 14, 24, 0.55) !important;
  backdrop-filter: blur(5px) saturate(160%) !important;
  -webkit-backdrop-filter: blur(5px) saturate(160%) !important;
}
.bhp-btn-icon-danger:hover,
.bhp-btn-danger-soft:hover {
  background-color: rgba(255, 160, 148, 0.22) !important;
  color: #ffffff !important;
  border-color: rgba(255, 214, 207, 0.42) !important;
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.2), inset 0 1px 0 rgba(255, 255, 255, 0.4) !important;
}
/* 主行动：更亮的磨砂玻璃 + 顶部镜面高光 */
#boss-pro-panel .bhp-btn-primary,
#boss-pro-panel .boss-btn.bhp-btn-primary,
#boss-settings-dialog .bhp-btn-primary,
#boss-settings-dialog .boss-btn.bhp-btn-primary,
#boss-activation-dialog .bhp-btn-primary,
#boss-activation-dialog .bhp-plan-btn-primary,
#boss-activation-dialog #activate-btn,
#boss-settings-dialog #analytics-activate-btn,
#letter-overlay .bhp-welcome-footer .bhp-btn,
#guide-tooltip .bhp-guide-btn-primary {
  background-color: rgba(228, 239, 235, 0.24) !important;
  background-image:
    linear-gradient(180deg, rgba(255, 255, 255, 0.36) 0%, rgba(255, 255, 255, 0.12) 20%, transparent 48%),
    linear-gradient(0deg, rgba(255, 255, 255, 0.12) 0%, transparent 16%) !important;
  color: #ffffff !important;
  border: 1px solid rgba(255, 255, 255, 0.46) !important;
  box-shadow:
    inset 0 0 0 1px rgba(255, 255, 255, 0.22),
    inset 0 1px 0 rgba(255, 255, 255, 0.82),
    inset 0 -1px 0 rgba(255, 255, 255, 0.12),
    0 14px 32px -14px rgba(3, 14, 24, 0.75) !important;
  backdrop-filter: blur(6px) saturate(170%) !important;
  -webkit-backdrop-filter: blur(6px) saturate(170%) !important;
}
#boss-pro-panel .bhp-btn-primary:hover,
#boss-pro-panel .boss-btn.bhp-btn-primary:hover,
#boss-settings-dialog .bhp-btn-primary:hover,
#boss-settings-dialog .boss-btn.bhp-btn-primary:hover,
#boss-activation-dialog .bhp-btn-primary:hover,
#boss-activation-dialog .bhp-plan-btn-primary:hover,
#boss-activation-dialog #activate-btn:hover,
#boss-settings-dialog #analytics-activate-btn:hover,
#letter-overlay .bhp-welcome-footer .bhp-btn:hover,
#guide-tooltip .bhp-guide-btn-primary:hover {
  background-color: rgba(236, 246, 244, 0.34) !important;
  background-image:
    linear-gradient(180deg, rgba(255, 255, 255, 0.46) 0%, rgba(255, 255, 255, 0.16) 22%, transparent 52%),
    linear-gradient(0deg, rgba(255, 255, 255, 0.16) 0%, transparent 16%) !important;
  color: #ffffff !important;
  border-color: rgba(255, 255, 255, 0.62) !important;
  box-shadow:
    inset 0 0 0 1px rgba(255, 255, 255, 0.28),
    inset 0 1px 0 rgba(255, 255, 255, 0.92),
    0 16px 36px -14px rgba(3, 14, 24, 0.8) !important;
}
#boss-pro-panel .bhp-btn-primary:active,
#boss-pro-panel .boss-btn.bhp-btn-primary:active,
#boss-settings-dialog .bhp-btn-primary:active,
#boss-settings-dialog .boss-btn.bhp-btn-primary:active,
#boss-activation-dialog .bhp-btn-primary:active,
#boss-activation-dialog .bhp-plan-btn-primary:active,
#boss-activation-dialog #activate-btn:active,
#boss-settings-dialog #analytics-activate-btn:active,
#letter-overlay .bhp-welcome-footer .bhp-btn:active,
#guide-tooltip .bhp-guide-btn-primary:active {
  background-color: rgba(228, 239, 235, 0.2) !important;
  color: #ffffff !important;
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.24), inset 0 2px 6px rgba(3, 14, 24, 0.35), inset 0 1px 0 rgba(255, 255, 255, 0.4) !important;
}
#boss-pro-panel .bhp-btn-primary:disabled,
#boss-pro-panel .boss-btn.bhp-btn-primary:disabled,
#boss-settings-dialog .bhp-btn-primary:disabled,
#boss-settings-dialog .boss-btn.bhp-btn-primary:disabled,
#boss-activation-dialog .bhp-btn-primary:disabled,
#boss-activation-dialog #activate-btn:disabled,
#boss-settings-dialog #analytics-activate-btn:disabled,
#letter-overlay .bhp-welcome-footer .bhp-btn:disabled {
  background-color: rgba(228, 239, 235, 0.12) !important;
  color: rgba(255, 255, 255, 0.6) !important;
  border-color: rgba(255, 255, 255, 0.2) !important;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.24) !important;
}
#boss-pro-panel .boss-btn.is-running,
#boss-pro-panel .bhp-btn.is-running {
  background-color: rgba(255, 208, 200, 0.24) !important;
  background-image:
    linear-gradient(180deg, rgba(255, 255, 255, 0.32) 0%, rgba(255, 255, 255, 0.1) 20%, transparent 48%),
    linear-gradient(0deg, rgba(255, 255, 255, 0.1) 0%, transparent 16%) !important;
  color: #ffffff !important;
  border-color: rgba(255, 255, 255, 0.42) !important;
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.22), inset 0 1px 0 rgba(255, 255, 255, 0.72), 0 14px 32px -14px rgba(3, 14, 24, 0.72) !important;
}
#boss-pro-panel .boss-btn.is-running:hover,
#boss-pro-panel .bhp-btn.is-running:hover {
  background-color: rgba(255, 222, 216, 0.34) !important;
  color: #ffffff !important;
}
.bhp-resume-card-actions .bhp-btn {
  border-radius: 999px !important;
  min-height: 34px !important;
}

/* 开关：深色玻璃轨道 + 玻璃旋钮 */
.toggle-switch,
.toggle-switch.is-on {
  background-color: rgba(14, 37, 52, 0.34) !important;
  border: 1px solid rgba(255, 255, 255, 0.24) !important;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.14), inset 0 2px 6px rgba(3, 14, 24, 0.4) !important;
  backdrop-filter: blur(4px) !important;
  -webkit-backdrop-filter: blur(4px) !important;
}
.toggle-switch.is-on {
  background-color: rgba(190, 232, 232, 0.3) !important;
  border-color: rgba(255, 255, 255, 0.4) !important;
}
.toggle-slider,
.toggle-switch.is-on .toggle-slider {
  background: rgba(255, 255, 255, 0.55) !important;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.8), 0 2px 6px rgba(3, 14, 24, 0.45) !important;
}
.toggle-switch.is-on .toggle-slider {
  background: #ffffff !important;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.95), 0 2px 8px rgba(3, 14, 24, 0.5), 0 0 12px rgba(200, 240, 236, 0.45) !important;
}

/* ---------- 弹窗：冰川场景玻璃面板 ---------- */
.bhp-modal-backdrop {
  background: rgba(4, 16, 26, 0.5) !important;
  backdrop-filter: blur(6px) !important;
  -webkit-backdrop-filter: blur(6px) !important;
}
.bhp-modal,
#boss-settings-dialog,
#boss-activation-dialog {
  background-color: #0f2b3a !important;
  background-image: var(--bhp-scene-bg) !important;
  border: 1px solid rgba(255, 255, 255, 0.26) !important;
  border-radius: 30px !important;
  color: rgba(255, 255, 255, 0.92) !important;
  box-shadow: 0 30px 72px -22px rgba(3, 14, 24, 0.75), inset 0 1px 0 rgba(255, 255, 255, 0.28) !important;
  backdrop-filter: blur(22px) saturate(140%) !important;
  -webkit-backdrop-filter: blur(22px) saturate(140%) !important;
}
.bhp-modal-header {
  background: transparent !important;
  color: #ffffff !important;
}
.bhp-modal-header h2 {
  color: #ffffff !important;
}
.bhp-modal-header p {
  color: rgba(255, 255, 255, 0.7) !important;
}
.bhp-modal-close {
  background-color: rgba(255, 255, 255, 0.12) !important;
  background-image: var(--bhp-glass-sheen) !important;
  border: 1px solid rgba(255, 255, 255, 0.26) !important;
  color: #ffffff !important;
  box-shadow: var(--bhp-glass-edge), 0 4px 12px -6px rgba(3, 14, 24, 0.55) !important;
  backdrop-filter: blur(5px) saturate(160%) !important;
  -webkit-backdrop-filter: blur(5px) saturate(160%) !important;
}
.bhp-modal-close:hover {
  background-color: rgba(255, 255, 255, 0.22) !important;
  color: #ffffff !important;
  border-color: rgba(255, 255, 255, 0.44) !important;
}
.bhp-modal-body {
  background: transparent !important;
}
.bhp-modal-footer {
  background: transparent !important;
  border-top: 1px solid rgba(255, 255, 255, 0.14) !important;
}

/* 侧边分段导航：玻璃胶囊轨道 + 磨砂选中片 */
#boss-settings-dialog .bhp-tabs {
  background-color: rgba(14, 37, 52, 0.24) !important;
  background-image: var(--bhp-glass-sheen) !important;
  border: 1px solid rgba(255, 255, 255, 0.24) !important;
  box-shadow: var(--bhp-glass-shadow) !important;
  backdrop-filter: blur(5px) saturate(160%) !important;
  -webkit-backdrop-filter: blur(5px) saturate(160%) !important;
}
.settings-tab {
  background: transparent !important;
  color: rgba(255, 255, 255, 0.74) !important;
  border: 1px solid transparent !important;
  box-shadow: none !important;
}
.settings-tab:hover {
  background: rgba(255, 255, 255, 0.08) !important;
  color: #ffffff !important;
}
.settings-tab.active {
  background-color: rgba(255, 255, 255, 0.16) !important;
  background-image: var(--bhp-glass-sheen) !important;
  color: #ffffff !important;
  border: 1px solid rgba(255, 255, 255, 0.3) !important;
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.16), inset 0 1px 0 rgba(255, 255, 255, 0.62), inset 0 -1px 0 rgba(255, 255, 255, 0.1), 0 10px 28px -20px rgba(8, 24, 50, 0.38), 0 1px 3px rgba(8, 24, 50, 0.12) !important;
  backdrop-filter: blur(5px) saturate(160%) !important;
  -webkit-backdrop-filter: blur(5px) saturate(160%) !important;
}
.setting-item {
  background-color: rgba(14, 37, 52, 0.22) !important;
  background-image: var(--bhp-glass-sheen) !important;
  border: 1px solid rgba(255, 255, 255, 0.22) !important;
  box-shadow: var(--bhp-glass-shadow) !important;
  backdrop-filter: blur(8px) saturate(160%) !important;
  -webkit-backdrop-filter: blur(8px) saturate(160%) !important;
  padding: 24px !important;
}
.setting-item:hover {
  border-color: rgba(255, 255, 255, 0.3) !important;
  box-shadow: var(--bhp-glass-shadow), 0 14px 32px -16px rgba(3, 14, 24, 0.65) !important;
}
.setting-item-title {
  color: #ffffff !important;
}
.setting-item-desc {
  color: rgba(255, 255, 255, 0.68) !important;
}
.setting-item-head {
  align-items: flex-start !important;
}

/* 简历中心（玻璃卡片内的次级玻璃） */
.bhp-resume-file-info {
  color: rgba(255, 255, 255, 0.64) !important;
}
.bhp-resume-empty {
  background-color: rgba(14, 37, 52, 0.22) !important;
  border: 1px dashed rgba(255, 255, 255, 0.28) !important;
  color: rgba(255, 255, 255, 0.66) !important;
}
.bhp-resume-card {
  background-color: rgba(14, 37, 52, 0.22) !important;
  background-image: var(--bhp-glass-sheen) !important;
  border: 1px solid rgba(255, 255, 255, 0.2) !important;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.26), 0 6px 16px -12px rgba(3, 14, 24, 0.55) !important;
  backdrop-filter: blur(5px) saturate(160%) !important;
  -webkit-backdrop-filter: blur(5px) saturate(160%) !important;
}
.bhp-resume-card:hover {
  border-color: rgba(255, 255, 255, 0.36) !important;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.34), 0 8px 20px -12px rgba(3, 14, 24, 0.6) !important;
}
.bhp-resume-card.is-selected {
  background-color: rgba(255, 255, 255, 0.14) !important;
  border-color: rgba(255, 255, 255, 0.48) !important;
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.2), inset 0 1px 0 rgba(255, 255, 255, 0.6), 0 10px 24px -14px rgba(3, 14, 24, 0.65) !important;
}
.bhp-resume-card-name {
  color: #ffffff !important;
}
.bhp-resume-card-meta {
  color: rgba(255, 255, 255, 0.62) !important;
}
.bhp-resume-badge {
  background-color: rgba(255, 255, 255, 0.12) !important;
  background-image: var(--bhp-glass-sheen) !important;
  color: rgba(255, 255, 255, 0.9) !important;
  border: 1px solid rgba(255, 255, 255, 0.24) !important;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.32) !important;
}
.bhp-resume-badge.is-ai {
  background-color: rgba(190, 232, 232, 0.18) !important;
  color: #d9f6f3 !important;
  border-color: rgba(210, 242, 240, 0.4) !important;
}
.bhp-resume-badge.is-default {
  background-color: rgba(255, 255, 255, 0.24) !important;
  color: #ffffff !important;
  border-color: rgba(255, 255, 255, 0.46) !important;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.55) !important;
}
.bhp-resume-badge.is-warn {
  background-color: rgba(255, 255, 255, 0.06) !important;
  color: rgba(255, 255, 255, 0.66) !important;
  border-color: rgba(255, 255, 255, 0.18) !important;
}
.bhp-resume-analysis {
  background-color: rgba(8, 24, 36, 0.3) !important;
  background-image: var(--bhp-glass-sheen) !important;
  border: 1px solid rgba(255, 255, 255, 0.2) !important;
  color: rgba(255, 255, 255, 0.86) !important;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.16), inset 0 8px 20px -14px rgba(3, 14, 24, 0.5) !important;
  backdrop-filter: blur(5px) saturate(160%) !important;
  -webkit-backdrop-filter: blur(5px) saturate(160%) !important;
}
.bhp-resume-analysis-title {
  color: #ffffff !important;
}
.bhp-resume-profile-label {
  color: rgba(255, 255, 255, 0.94) !important;
}
.bhp-resume-analysis-empty {
  color: rgba(255, 255, 255, 0.6) !important;
}
.bhp-chip {
  background-color: rgba(255, 255, 255, 0.12) !important;
  background-image: var(--bhp-glass-sheen) !important;
  color: #ffffff !important;
  border: 1px solid rgba(255, 255, 255, 0.24) !important;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.32) !important;
}
.bhp-resume-raw-toggle {
  color: #d5f2f0 !important;
}
.bhp-resume-raw-text {
  background-color: rgba(8, 24, 36, 0.36) !important;
  border: 1px solid rgba(255, 255, 255, 0.18) !important;
  color: rgba(255, 255, 255, 0.82) !important;
}
.bhp-ai-greeting::before {
  background: linear-gradient(90deg, transparent, rgba(255, 255, 255, 0.24), transparent) !important;
}
.bhp-ai-greeting-title {
  color: #ffffff !important;
}
.bhp-ai-greeting-desc {
  color: rgba(255, 255, 255, 0.66) !important;
}
#ai-test-status,
#greet-preview-status {
  color: rgba(255, 255, 255, 0.68) !important;
}
#ai-test-status.is-success,
#greet-preview-status.is-success {
  color: #c8f0ec !important;
}
#ai-test-status.is-error,
#greet-preview-status.is-error {
  color: #ffd6cf !important;
}
.bhp-ai-config.is-locked {
  opacity: 0.55 !important;
}
.bhp-greetings-list {
  background-color: rgba(8, 24, 36, 0.26) !important;
  border: 1px solid rgba(255, 255, 255, 0.18) !important;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.14) !important;
  backdrop-filter: blur(5px) saturate(160%) !important;
  -webkit-backdrop-filter: blur(5px) saturate(160%) !important;
}
.bhp-greeting-item {
  background-color: rgba(255, 255, 255, 0.08) !important;
  border: 1px solid rgba(255, 255, 255, 0.18) !important;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.26) !important;
}
.bhp-greeting-index {
  color: rgba(255, 255, 255, 0.66) !important;
}
.greeting-input,
.bhp-greeting-input {
  background-color: rgba(14, 37, 52, 0.3) !important;
  background-image: linear-gradient(180deg, rgba(255, 255, 255, 0.08) 0%, transparent 30%) !important;
  border: 1px solid rgba(255, 255, 255, 0.2) !important;
  color: #ffffff !important;
}
.bhp-greetings-empty {
  color: rgba(255, 255, 255, 0.62) !important;
}
.bhp-resume-item {
  background-color: rgba(14, 37, 52, 0.26) !important;
  border: 1px solid rgba(255, 255, 255, 0.18) !important;
  color: rgba(255, 255, 255, 0.86) !important;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.16) !important;
}
.bhp-resume-name,
.bhp-file-info {
  color: rgba(255, 255, 255, 0.78) !important;
}

/* 招聘者状态下拉：玻璃菜单 */
#recruiter-status-select .select-header {
  background-color: rgba(14, 37, 52, 0.26) !important;
  background-image: linear-gradient(180deg, rgba(255, 255, 255, 0.1) 0%, rgba(255, 255, 255, 0.02) 14%, transparent 32%) !important;
  border: 1px solid rgba(255, 255, 255, 0.22) !important;
  color: #ffffff !important;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.16) !important;
  backdrop-filter: blur(5px) saturate(160%) !important;
  -webkit-backdrop-filter: blur(5px) saturate(160%) !important;
}
#recruiter-status-select .select-header:hover {
  border-color: rgba(255, 255, 255, 0.38) !important;
  background-color: rgba(20, 50, 64, 0.34) !important;
}
#recruiter-status-select .select-value {
  color: #ffffff !important;
}
#recruiter-status-select .select-clear {
  color: rgba(255, 255, 255, 0.64) !important;
}
#recruiter-status-select .select-clear:hover {
  color: #ffd6cf !important;
  background: rgba(255, 255, 255, 0.12) !important;
}
#recruiter-status-select .select-icon {
  color: rgba(255, 255, 255, 0.7) !important;
}
#recruiter-status-select .select-options {
  background-color: rgba(14, 37, 52, 0.82) !important;
  background-image: var(--bhp-glass-sheen) !important;
  border: 1px solid rgba(255, 255, 255, 0.26) !important;
  box-shadow: 0 18px 44px -14px rgba(3, 14, 24, 0.7), var(--bhp-glass-edge) !important;
  backdrop-filter: blur(18px) saturate(160%) !important;
  -webkit-backdrop-filter: blur(18px) saturate(160%) !important;
}
#recruiter-status-select .select-option {
  color: rgba(255, 255, 255, 0.84) !important;
}
#recruiter-status-select .select-option:hover {
  background: rgba(255, 255, 255, 0.12) !important;
  color: #ffffff !important;
}
#recruiter-status-select .select-option.selected {
  background-color: rgba(255, 255, 255, 0.18) !important;
  background-image: var(--bhp-glass-sheen) !important;
  color: #ffffff !important;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.44), inset 0 0 0 1px rgba(255, 255, 255, 0.16) !important;
}
#recruiter-status-select .check-icon {
  color: #ffffff !important;
}

/* ---------- 激活弹窗 ---------- */
.bhp-activation-body {
  background: transparent !important;
}
.bhp-vip-badge {
  background-color: rgba(255, 255, 255, 0.12) !important;
  background-image: var(--bhp-glass-sheen) !important;
  color: #ffffff !important;
  border: 1px solid rgba(255, 255, 255, 0.26) !important;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.42) !important;
  backdrop-filter: blur(5px) !important;
  -webkit-backdrop-filter: blur(5px) !important;
}
.bhp-vip-title {
  color: #ffffff !important;
}
.bhp-plan-card,
.bhp-plan-card.is-featured {
  background-color: rgba(14, 37, 52, 0.24) !important;
  background-image: var(--bhp-glass-sheen) !important;
  border: 1px solid rgba(255, 255, 255, 0.22) !important;
  box-shadow: var(--bhp-glass-shadow) !important;
}
.bhp-plan-card.is-featured {
  background-color: rgba(255, 255, 255, 0.12) !important;
  border-color: rgba(255, 255, 255, 0.46) !important;
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.18), inset 0 1px 0 rgba(255, 255, 255, 0.7), 0 16px 36px -16px rgba(3, 14, 24, 0.7) !important;
}
.bhp-plan-tag {
  background-color: rgba(255, 255, 255, 0.12) !important;
  background-image: var(--bhp-glass-sheen) !important;
  color: #ffffff !important;
  border: 1px solid rgba(255, 255, 255, 0.24) !important;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.36), 0 4px 10px -6px rgba(3, 14, 24, 0.5) !important;
}
.bhp-plan-card.is-featured .bhp-plan-tag {
  background-color: rgba(255, 255, 255, 0.26) !important;
  color: #ffffff !important;
  border-color: rgba(255, 255, 255, 0.5) !important;
}
.bhp-plan-name {
  color: rgba(255, 255, 255, 0.78) !important;
}
.bhp-plan-price {
  color: #ffffff !important;
}
.bhp-plan-price span {
  color: rgba(255, 255, 255, 0.64) !important;
}
.bhp-plan-note {
  color: rgba(255, 255, 255, 0.66) !important;
}
.bhp-activation-divider {
  color: rgba(255, 255, 255, 0.64) !important;
}
.bhp-activation-divider::before,
.bhp-activation-divider::after {
  background: linear-gradient(90deg, transparent, rgba(255, 255, 255, 0.24), transparent) !important;
}
#activation-code-input {
  color: #ffffff !important;
}
#activation-status {
  color: rgba(255, 255, 255, 0.68) !important;
}
#activation-status.is-error { color: #ffd6cf !important; }
#activation-status.is-success { color: #c8f0ec !important; }
.bhp-vip-link-row {
  color: rgba(255, 255, 255, 0.62) !important;
}

/* ---------- 投递数据分析 ---------- */
.bhp-analytics-title {
  color: #ffffff !important;
}
.bhp-analytics-actions .bhp-btn {
  background-color: rgba(255, 255, 255, 0.1) !important;
  background-image: var(--bhp-glass-sheen) !important;
  color: #ffffff !important;
  border: 1px solid rgba(255, 255, 255, 0.24) !important;
  box-shadow: var(--bhp-glass-edge), 0 6px 16px -10px rgba(3, 14, 24, 0.55) !important;
  backdrop-filter: blur(5px) saturate(160%) !important;
  -webkit-backdrop-filter: blur(5px) saturate(160%) !important;
}
.bhp-analytics-actions .bhp-btn:hover {
  background-color: rgba(255, 255, 255, 0.2) !important;
  color: #ffffff !important;
  border-color: rgba(255, 255, 255, 0.42) !important;
}
.bhp-analytics-card {
  background-color: rgba(14, 37, 52, 0.24) !important;
  background-image: var(--bhp-glass-sheen) !important;
  border: 1px solid rgba(255, 255, 255, 0.22) !important;
  box-shadow: var(--bhp-glass-shadow) !important;
}
.bhp-analytics-card-value {
  color: #ffffff !important;
}
.bhp-analytics-card.is-primary .bhp-analytics-card-value { color: #ffffff !important; }
.bhp-analytics-card.is-success .bhp-analytics-card-value { color: #c8f0ec !important; }
.bhp-analytics-card.is-warning .bhp-analytics-card-value { color: #e6f7f5 !important; }
.bhp-analytics-card.is-danger .bhp-analytics-card-value { color: #ffd6cf !important; }
.bhp-analytics-card-label {
  color: rgba(255, 255, 255, 0.66) !important;
}
.bhp-analytics-section {
  background-color: rgba(14, 37, 52, 0.22) !important;
  background-image: var(--bhp-glass-sheen) !important;
  border: 1px solid rgba(255, 255, 255, 0.22) !important;
  box-shadow: var(--bhp-glass-shadow) !important;
}
.bhp-analytics-section-title {
  color: #ffffff !important;
}
.bhp-analytics-section-sub {
  color: rgba(255, 255, 255, 0.6) !important;
}
.bhp-trend-count,
.bhp-trend-label {
  color: rgba(255, 255, 255, 0.62) !important;
}
#boss-settings-dialog .bhp-trend-bar {
  background-color: rgba(255, 255, 255, 0.7) !important;
  background-image: linear-gradient(180deg, rgba(255, 255, 255, 0.92) 0%, rgba(190, 232, 232, 0.5) 100%) !important;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.8), 0 4px 14px -6px rgba(200, 240, 236, 0.45) !important;
}
#boss-settings-dialog .bhp-trend-col.is-today .bhp-trend-bar {
  background-color: #ffffff !important;
  background-image: linear-gradient(180deg, #ffffff 0%, #b9ebe6 100%) !important;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.95), 0 6px 18px -4px rgba(200, 240, 236, 0.65) !important;
}
#boss-settings-dialog .bhp-trend-col.is-zero .bhp-trend-bar {
  background-color: rgba(255, 255, 255, 0.16) !important;
  background-image: none !important;
  box-shadow: none !important;
}
.bhp-trend-col.is-today .bhp-trend-label {
  color: #ffffff !important;
}
.bhp-dist-name {
  color: rgba(255, 255, 255, 0.86) !important;
}
.bhp-dist-track {
  background-color: rgba(14, 37, 52, 0.34) !important;
  border: 1px solid rgba(255, 255, 255, 0.16) !important;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.12) !important;
}
.bhp-dist-fill,
.bhp-dist-row.is-1 .bhp-dist-fill { background: linear-gradient(90deg, rgba(255, 255, 255, 0.92), rgba(210, 242, 240, 0.82)) !important; }
.bhp-dist-row.is-2 .bhp-dist-fill { background: linear-gradient(90deg, #c8f0ec, #9fd8d8) !important; }
.bhp-dist-row.is-3 .bhp-dist-fill { background: linear-gradient(90deg, rgba(200, 240, 236, 0.85), rgba(150, 205, 210, 0.75)) !important; }
.bhp-dist-row.is-4 .bhp-dist-fill { background: linear-gradient(90deg, rgba(200, 240, 236, 0.7), rgba(150, 205, 210, 0.62)) !important; }
.bhp-dist-row.is-5 .bhp-dist-fill { background: linear-gradient(90deg, rgba(200, 240, 236, 0.55), rgba(150, 205, 210, 0.48)) !important; }
.bhp-dist-row.is-6 .bhp-dist-fill { background: linear-gradient(90deg, rgba(200, 240, 236, 0.4), rgba(150, 205, 210, 0.36)) !important; }
.bhp-dist-count {
  color: rgba(255, 255, 255, 0.66) !important;
}
.bhp-analytics-footnote {
  color: rgba(255, 255, 255, 0.58) !important;
}
.bhp-analytics-empty {
  color: rgba(255, 255, 255, 0.68) !important;
}
.bhp-analytics-lock-title {
  color: #ffffff !important;
}
.bhp-analytics-lock-desc {
  color: rgba(255, 255, 255, 0.66) !important;
}
.bhp-analytics-lock-icon {
  background-color: rgba(255, 255, 255, 0.1) !important;
  border: 1px solid rgba(255, 255, 255, 0.24) !important;
  box-shadow: var(--bhp-glass-edge) !important;
}

/* ---------- 评论 / 空状态 ---------- */
.bhp-comment-empty-icon {
  background-color: rgba(255, 255, 255, 0.12) !important;
  color: #ffffff !important;
  border: 1px solid rgba(255, 255, 255, 0.24) !important;
  box-shadow: var(--bhp-glass-edge) !important;
}
.bhp-comment-empty-title {
  color: #ffffff !important;
}
.bhp-comment-empty-desc,
.bhp-comments-empty,
.bhp-comments-loading {
  color: rgba(255, 255, 255, 0.66) !important;
}
.bhp-comments-company {
  border-bottom: 1px solid rgba(255, 255, 255, 0.18) !important;
  color: #ffffff !important;
}
.bhp-comments-company::before {
  background: #c8f0ec !important;
}
.bhp-comment-card {
  background-color: rgba(14, 37, 52, 0.24) !important;
  background-image: var(--bhp-glass-sheen) !important;
  border: 1px solid rgba(255, 255, 255, 0.22) !important;
  box-shadow: var(--bhp-glass-shadow) !important;
  backdrop-filter: blur(5px) saturate(160%) !important;
  -webkit-backdrop-filter: blur(5px) saturate(160%) !important;
}
.bhp-comment-card:hover {
  border-color: rgba(255, 255, 255, 0.34) !important;
}
.bhp-comment-text {
  color: rgba(255, 255, 255, 0.86) !important;
}
.bhp-comment-meta {
  color: rgba(255, 255, 255, 0.58) !important;
}
.bhp-comment-meta .who {
  color: rgba(255, 255, 255, 0.86) !important;
}
.bhp-comment-meta .avatar {
  background: rgba(255, 255, 255, 0.14) !important;
  color: #ffffff !important;
  border: 1px solid rgba(255, 255, 255, 0.24) !important;
}
.bhp-comment-form {
  background: transparent !important;
  border-top: 1px solid rgba(255, 255, 255, 0.16) !important;
}
.bhp-comment-input {
  background-color: rgba(14, 37, 52, 0.26) !important;
  color: #ffffff !important;
  border: 1px solid rgba(255, 255, 255, 0.22) !important;
}
.bhp-comment-submit {
  background-color: rgba(228, 239, 235, 0.24) !important;
  background-image:
    linear-gradient(180deg, rgba(255, 255, 255, 0.34) 0%, rgba(255, 255, 255, 0.1) 20%, transparent 48%),
    linear-gradient(0deg, rgba(255, 255, 255, 0.12) 0%, transparent 16%) !important;
  color: #ffffff !important;
  border: 1px solid rgba(255, 255, 255, 0.44) !important;
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.2), inset 0 1px 0 rgba(255, 255, 255, 0.78), 0 10px 24px -12px rgba(3, 14, 24, 0.65) !important;
}
.bhp-comment-submit:hover {
  background-color: rgba(236, 246, 244, 0.34) !important;
  color: #ffffff !important;
}

/* ---------- 迷你图标 / Toast：深色液态玻璃 ---------- */
.bhp-mini-icon {
  background-color: rgba(14, 37, 52, 0.5) !important;
  background-image: var(--bhp-glass-sheen) !important;
  color: #ffffff !important;
  border: 1px solid rgba(255, 255, 255, 0.32) !important;
  box-shadow: var(--bhp-glass-edge), 0 12px 30px -10px rgba(3, 14, 24, 0.65) !important;
  backdrop-filter: blur(14px) saturate(160%) !important;
  -webkit-backdrop-filter: blur(14px) saturate(160%) !important;
}
.bhp-mini-icon:hover {
  background-color: rgba(20, 50, 64, 0.66) !important;
  color: #ffffff !important;
  border-color: rgba(255, 255, 255, 0.5) !important;
}
.bhp-toast {
  background-color: rgba(14, 37, 52, 0.62) !important;
  background-image: var(--bhp-glass-sheen) !important;
  border: 1px solid rgba(255, 255, 255, 0.3) !important;
  color: #ffffff !important;
  box-shadow: var(--bhp-glass-edge), 0 14px 34px -12px rgba(3, 14, 24, 0.65) !important;
  backdrop-filter: blur(16px) saturate(160%) !important;
  -webkit-backdrop-filter: blur(16px) saturate(160%) !important;
}
.bhp-toast-icon {
  background: rgba(255, 255, 255, 0.14) !important;
  color: #ffffff !important;
  border: 1px solid rgba(255, 255, 255, 0.24) !important;
}
.bhp-toast-error .bhp-toast-icon {
  color: #ffd6cf !important;
}
.bhp-toast-info .bhp-toast-icon {
  color: #d9f6f3 !important;
}

/* ---------- 欢迎弹窗：整幅冰川玻璃面板 ---------- */
#letter-overlay.bhp-welcome-overlay {
  background: rgba(4, 16, 26, 0.5) !important;
  backdrop-filter: blur(6px) !important;
  -webkit-backdrop-filter: blur(6px) !important;
}
.bhp-welcome {
  background-color: #0f2b3a !important;
  background-image: var(--bhp-scene-bg) !important;
  border: 1px solid rgba(255, 255, 255, 0.26) !important;
  border-radius: 30px !important;
  box-shadow: 0 30px 72px -22px rgba(3, 14, 24, 0.75), inset 0 1px 0 rgba(255, 255, 255, 0.28) !important;
  color: rgba(255, 255, 255, 0.92) !important;
  backdrop-filter: blur(22px) saturate(140%) !important;
  -webkit-backdrop-filter: blur(22px) saturate(140%) !important;
  scrollbar-color: rgba(255, 255, 255, 0.3) transparent !important;
}
.bhp-welcome-hero {
  background: transparent !important;
  color: #ffffff !important;
  margin: 0 !important;
  padding: 28px 28px 12px !important;
}
.bhp-welcome-logo {
  background: rgba(255, 255, 255, 0.14) !important;
  color: #ffffff !important;
  border: 1px solid rgba(255, 255, 255, 0.32) !important;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.6), 0 6px 16px -8px rgba(3, 14, 24, 0.6) !important;
  backdrop-filter: blur(5px) !important;
  -webkit-backdrop-filter: blur(5px) !important;
}
.bhp-welcome-badge {
  background-color: rgba(255, 255, 255, 0.12) !important;
  background-image: var(--bhp-glass-sheen) !important;
  color: #ffffff !important;
  border: 1px solid rgba(255, 255, 255, 0.26) !important;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.42) !important;
  backdrop-filter: blur(5px) !important;
  -webkit-backdrop-filter: blur(5px) !important;
}
.bhp-welcome-hero h2 {
  color: #ffffff !important;
}
.bhp-welcome-hero p {
  color: rgba(255, 255, 255, 0.76) !important;
}
.bhp-welcome-body {
  background: transparent !important;
  padding: 18px 26px 6px !important;
}
.bhp-welcome-feature {
  background-color: rgba(14, 37, 52, 0.24) !important;
  background-image: var(--bhp-glass-sheen) !important;
  border: 1px solid rgba(255, 255, 255, 0.22) !important;
  box-shadow: var(--bhp-glass-shadow) !important;
  backdrop-filter: blur(6px) saturate(160%) !important;
  -webkit-backdrop-filter: blur(6px) saturate(160%) !important;
}
.bhp-welcome-feature .ico {
  background: rgba(255, 255, 255, 0.14) !important;
  color: #ffffff !important;
  border: 1px solid rgba(255, 255, 255, 0.26) !important;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.42) !important;
}
.bhp-welcome-feature h4 {
  color: #ffffff !important;
}
.bhp-welcome-feature p {
  color: rgba(255, 255, 255, 0.68) !important;
}
.bhp-welcome-tip {
  background-color: rgba(228, 239, 235, 0.14) !important;
  background-image: var(--bhp-glass-sheen) !important;
  border: 1px solid rgba(255, 255, 255, 0.22) !important;
  color: rgba(255, 255, 255, 0.86) !important;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.24) !important;
  backdrop-filter: blur(5px) !important;
  -webkit-backdrop-filter: blur(5px) !important;
}
.bhp-welcome-footer {
  background: transparent !important;
  border-top: 1px solid rgba(255, 255, 255, 0.14) !important;
}
.bhp-welcome-footer-note {
  color: rgba(255, 255, 255, 0.62) !important;
}

/* ---------- 新手引导：着色玻璃浮层 ---------- */
#guide-overlay.bhp-guide-overlay {
  background: rgba(4, 16, 26, 0.5) !important;
}
#guide-tooltip.bhp-guide-tooltip {
  background-color: rgba(14, 37, 52, 0.58) !important;
  background-image: var(--bhp-glass-sheen) !important;
  border: 1px solid rgba(255, 255, 255, 0.28) !important;
  color: rgba(255, 255, 255, 0.92) !important;
  box-shadow: var(--bhp-glass-edge), 0 20px 48px -16px rgba(3, 14, 24, 0.7) !important;
  backdrop-filter: blur(18px) saturate(160%) !important;
  -webkit-backdrop-filter: blur(18px) saturate(160%) !important;
}
.bhp-guide-head {
  background: transparent !important;
  color: #ffffff !important;
}
.bhp-guide-title {
  color: #ffffff !important;
}
.bhp-guide-step {
  color: rgba(255, 255, 255, 0.62) !important;
}
.bhp-guide-body {
  color: rgba(255, 255, 255, 0.86) !important;
}
.bhp-guide-body .highlight {
  color: #d5f6f3 !important;
}
.bhp-guide-body .warning {
  color: #ffd6cf !important;
}
.bhp-guide-actions {
  background: transparent !important;
  border-top: 1px solid rgba(255, 255, 255, 0.16) !important;
}
.bhp-guide-btn-primary {
  background-color: rgba(228, 239, 235, 0.24) !important;
  background-image:
    linear-gradient(180deg, rgba(255, 255, 255, 0.34) 0%, rgba(255, 255, 255, 0.1) 20%, transparent 48%),
    linear-gradient(0deg, rgba(255, 255, 255, 0.12) 0%, transparent 16%) !important;
  color: #ffffff !important;
  border-color: rgba(255, 255, 255, 0.44) !important;
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.2), inset 0 1px 0 rgba(255, 255, 255, 0.78), 0 10px 24px -12px rgba(3, 14, 24, 0.65) !important;
}
.bhp-guide-btn-primary:hover {
  background-color: rgba(236, 246, 244, 0.34) !important;
  color: #ffffff !important;
}
.guide-highlight {
  background: transparent !important;
  box-shadow: 0 0 0 2px rgba(255, 255, 255, 0.72), 0 0 0 6px rgba(200, 240, 236, 0.22), 0 10px 28px -8px rgba(3, 14, 24, 0.55) !important;
}

/* ---------- 友情链接弹窗 ---------- */
#boss-friend-links-dialog {
  width: min(500px, calc(100vw - 28px));
  max-height: min(94vh, 720px);
}
#boss-friend-links-dialog .bhp-modal-header {
  padding-bottom: 12px;
}
.bhp-friend-links-body {
  padding: 2px 22px 18px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 12px;
  background: transparent;
  scrollbar-color: rgba(255, 255, 255, 0.3) transparent;
}
.bhp-friend-links-body::-webkit-scrollbar-thumb {
  background: rgba(255, 255, 255, 0.28) !important;
  border-radius: 999px !important;
}
.bhp-friend-links-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.bhp-friend-links-section-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.08em;
  color: rgba(255, 255, 255, 0.66);
}
.bhp-friend-links-section-title::before {
  content: "";
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: rgba(190, 244, 240, 0.95);
  box-shadow: 0 0 10px rgba(150, 230, 226, 0.65);
}
.bhp-friend-link-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 15px;
  border-radius: 20px;
  background-color: rgba(14, 37, 52, 0.26);
  background-image: var(--bhp-glass-sheen);
  border: 1px solid rgba(255, 255, 255, 0.22);
  box-shadow: var(--bhp-glass-shadow);
  backdrop-filter: blur(8px) saturate(160%);
  -webkit-backdrop-filter: blur(8px) saturate(160%);
}
.bhp-friend-link-name {
  color: #ffffff;
  font-size: 15px;
  font-weight: 700;
  letter-spacing: 0.01em;
}
.bhp-friend-link-desc {
  margin-top: 2px;
  color: rgba(255, 255, 255, 0.66);
  font-size: 12px;
  line-height: 1.5;
}
.bhp-friend-link-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.bhp-friend-link-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 13px;
  border-radius: 999px;
  text-decoration: none !important;
  font-size: 12px;
  font-weight: 600;
  color: #ffffff !important;
  background-color: rgba(255, 255, 255, 0.1);
  background-image: var(--bhp-glass-sheen);
  border: 1px solid rgba(255, 255, 255, 0.24);
  box-shadow: var(--bhp-glass-edge), 0 4px 12px -8px rgba(3, 14, 24, 0.5);
  backdrop-filter: blur(5px) saturate(160%);
  -webkit-backdrop-filter: blur(5px) saturate(160%);
  transition: background-color 0.18s ease, border-color 0.18s ease, transform 0.18s ease;
}
.bhp-friend-link-btn::after {
  content: "↗";
  font-size: 11px;
  opacity: 0.82;
}
.bhp-friend-link-btn:hover {
  background-color: rgba(255, 255, 255, 0.22);
  border-color: rgba(255, 255, 255, 0.46);
  color: #ffffff !important;
  transform: translateY(-1px);
}
.bhp-friend-link-btn:active {
  transform: translateY(0);
}
#boss-friend-links-dialog *:focus-visible {
  outline: 2px solid rgba(255, 255, 255, 0.85) !important;
  outline-offset: 2px !important;
}
#boss-pro-panel .bhp-footer-links-btn {
  display: inline-flex;
  align-items: center;
  margin-left: 2px;
  padding: 0 2px;
  border: 0 !important;
  border-radius: 0;
  background: transparent !important;
  box-shadow: none !important;
  color: rgba(255, 255, 255, 0.84) !important;
  font-family: inherit;
  font-size: 11px;
  font-weight: 600;
  line-height: 1.4;
  cursor: pointer;
  transition: color 0.18s ease;
}
#boss-pro-panel .bhp-footer-links-btn::before {
  content: "·";
  margin-right: 6px;
  color: rgba(255, 255, 255, 0.46);
}
#boss-pro-panel .bhp-footer-links-btn:hover {
  color: #ffffff !important;
  text-decoration: underline;
}
/* ---------- 标题栏适配 AI- 前缀与四个图标按钮 ---------- */
#boss-pro-panel .bhp-header-actions {
  gap: 6px !important;
}
#boss-pro-panel .bhp-header-actions .bhp-icon-btn {
  width: 34px !important;
  height: 34px !important;
  padding: 0 !important;
}
#boss-pro-panel .bhp-header-actions .bhp-icon-btn svg {
  width: 17px !important;
  height: 17px !important;
}
#boss-pro-panel .bhp-brand {
  flex: 1 1 auto !important;
  min-width: 0 !important;
}
#boss-pro-panel .bhp-brand-text {
  min-width: 0 !important;
}
#boss-pro-panel .bhp-brand-title {
  flex-wrap: nowrap !important;
  white-space: nowrap !important;
  font-size: 15px !important;
}

/* ---------- 实时动态：搜索 / 复制 / 放大 ---------- */
#boss-pro-panel .bhp-console-head {
  justify-content: flex-start !important;
  flex-wrap: wrap !important;
  gap: 8px !important;
}
#boss-pro-panel .bhp-console-tools {
  margin-left: auto;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 6px;
}
#boss-pro-panel .bhp-log-search-input {
  width: 148px;
  height: 26px;
  padding: 0 10px;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.24);
  background-color: rgba(8, 24, 36, 0.4);
  background-image: var(--bhp-glass-sheen);
  color: #ffffff;
  font-family: var(--bhp-font);
  font-size: 11px;
  outline: none;
  box-shadow: var(--bhp-glass-edge);
  transition: width 0.18s ease, border-color 0.18s ease;
}
#boss-pro-panel .bhp-log-search-input:focus {
  width: 172px;
  border-color: rgba(255, 255, 255, 0.55);
}
#boss-pro-panel .bhp-log-search-input::placeholder {
  color: rgba(255, 255, 255, 0.52);
}
#boss-pro-panel .bhp-log-search-input::-webkit-search-cancel-button {
  -webkit-appearance: none;
  width: 12px;
  height: 12px;
  cursor: pointer;
  background: linear-gradient(45deg, transparent 44%, rgba(255,255,255,.75) 44%, rgba(255,255,255,.75) 56%, transparent 56%), linear-gradient(-45deg, transparent 44%, rgba(255,255,255,.75) 44%, rgba(255,255,255,.75) 56%, transparent 56%);
}
#boss-pro-panel .bhp-log-tool-btn {
  height: 26px;
  padding: 0 10px;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.24);
  background-color: rgba(255, 255, 255, 0.1);
  background-image: var(--bhp-glass-sheen);
  color: #ffffff !important;
  font-family: var(--bhp-font);
  font-size: 11px;
  font-weight: 600;
  line-height: 1;
  cursor: pointer;
  white-space: nowrap;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  box-shadow: var(--bhp-glass-edge), 0 4px 12px -8px rgba(3, 14, 24, 0.5);
  transition: background-color 0.18s ease, border-color 0.18s ease, transform 0.18s ease;
}
#boss-pro-panel .bhp-log-tool-btn:hover {
  background-color: rgba(255, 255, 255, 0.2);
  border-color: rgba(255, 255, 255, 0.44);
  transform: translateY(-1px);
}
#boss-pro-panel .bhp-log-tool-btn:active {
  transform: translateY(0);
}
#boss-pro-panel #pro-log.boss-joblist-log,
#boss-pro-panel #pro-log.boss-chat-log {
  height: 320px;
}
#boss-pro-panel #pro-log .log-item.is-search-hidden {
  display: none !important;
}
#boss-pro-panel #pro-log .log-item mark {
  background: rgba(255, 224, 102, 0.3);
  color: #fff7cc;
  border-radius: 4px;
  padding: 0 2px;
  font-weight: 700;
}
#boss-pro-panel.bhp-log-focus .boss-joblist-controls,
#boss-pro-panel.bhp-log-focus .boss-chat-controls,
#boss-pro-panel.bhp-log-focus .bhp-stats {
  display: none !important;
}
#boss-pro-panel.bhp-log-focus #pro-log.boss-joblist-log,
#boss-pro-panel.bhp-log-focus #pro-log.boss-chat-log {
  height: 430px !important;
}

/* 滚动条与焦点环 */
#boss-pro-panel::-webkit-scrollbar-thumb,
.bhp-modal-body::-webkit-scrollbar-thumb,
.bhp-tab-panel::-webkit-scrollbar-thumb,
#pro-log::-webkit-scrollbar-thumb,
.bhp-comments::-webkit-scrollbar-thumb,
.bhp-greetings-list::-webkit-scrollbar-thumb,
#recruiter-status-select .select-options::-webkit-scrollbar-thumb,
.bhp-welcome::-webkit-scrollbar-thumb {
  background: rgba(255, 255, 255, 0.28) !important;
  border-radius: 999px !important;
}
#boss-pro-panel *:focus-visible,
#boss-settings-dialog *:focus-visible,
#boss-activation-dialog *:focus-visible,
#letter-overlay *:focus-visible,
#guide-tooltip *:focus-visible,
#boss-mini-icon:focus-visible {
  outline: 2px solid rgba(255, 255, 255, 0.85) !important;
  outline-offset: 2px !important;
}
#boss-pro-panel,
#guide-tooltip.bhp-guide-tooltip {
  scrollbar-color: rgba(255, 255, 255, 0.3) transparent !important;
}
#boss-settings-dialog .bhp-modal-footer .bhp-btn,
#boss-activation-dialog .bhp-modal-footer .bhp-btn {
  background-color: rgba(255, 255, 255, 0.1) !important;
  background-image: var(--bhp-glass-sheen) !important;
  border: 1px solid rgba(255, 255, 255, 0.24) !important;
  box-shadow: var(--bhp-glass-shadow) !important;
  color: #ffffff !important;
}
#boss-settings-dialog .bhp-modal-footer .bhp-btn:hover,
#boss-activation-dialog .bhp-modal-footer .bhp-btn:hover {
  background-color: rgba(255, 255, 255, 0.2) !important;
  border-color: rgba(255, 255, 255, 0.44) !important;
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.26), inset 0 1px 0 rgba(255, 255, 255, 0.74), 0 10px 24px -12px rgba(3, 14, 24, 0.65) !important;
  color: #ffffff !important;
}

/* ---------- 自动检测 GitHub 更新提示 ---------- */
#boss-pro-panel .bhp-update-banner {
  display: flex !important;
  align-items: center !important;
  gap: 10px !important;
  padding: 12px 12px 12px 14px !important;
  margin-bottom: 14px !important;
  border-radius: 18px !important;
  border: 1px solid rgba(var(--primary-rgb), 0.22) !important;
  background: linear-gradient(135deg, rgba(var(--primary-rgb), 0.13) 0%, rgba(255, 255, 255, 0.72) 100%) !important;
  box-shadow: 0 8px 20px -12px rgba(var(--primary-rgb), 0.42), inset 0 1px 0 rgba(255, 255, 255, 0.85) !important;
  color: var(--bhp-text) !important;
  font-family: inherit !important;
}
#boss-pro-panel .bhp-update-banner.is-hidden {
  display: none !important;
}
#boss-pro-panel .bhp-update-banner-icon {
  width: 34px !important;
  height: 34px !important;
  flex: 0 0 34px !important;
  border-radius: 11px !important;
  display: flex !important;
  align-items: center !important;
  justify-content: center !important;
  color: #ffffff !important;
  background: linear-gradient(135deg, var(--primary-color) 0%, var(--bhp-primary-2) 100%) !important;
  box-shadow: 0 8px 16px -8px rgba(var(--primary-rgb), 0.65) !important;
}
#boss-pro-panel .bhp-update-banner-icon svg {
  width: 18px !important;
  height: 18px !important;
  display: block !important;
}
#boss-pro-panel .bhp-update-banner-text {
  flex: 1 1 auto !important;
  min-width: 0 !important;
}
#boss-pro-panel .bhp-update-banner-title {
  display: flex !important;
  align-items: center !important;
  flex-wrap: wrap !important;
  gap: 6px !important;
  font-size: 13px !important;
  font-weight: 800 !important;
  line-height: 1.35 !important;
  color: var(--bhp-text) !important;
}
#boss-pro-panel .bhp-update-version {
  display: inline-flex !important;
  align-items: center !important;
  padding: 1px 6px !important;
  border-radius: 999px !important;
  background: rgba(var(--primary-rgb), 0.14) !important;
  color: var(--primary-color) !important;
  font-size: 10.5px !important;
  font-weight: 700 !important;
  line-height: 1.5 !important;
}
#boss-pro-panel .bhp-update-banner-desc {
  margin-top: 2px !important;
  font-size: 11px !important;
  line-height: 1.45 !important;
  color: var(--bhp-text-3) !important;
}
#boss-pro-panel .bhp-update-banner-actions {
  display: flex !important;
  flex-direction: column !important;
  align-items: flex-end !important;
  gap: 3px !important;
  flex: 0 0 auto !important;
}
#boss-pro-panel .bhp-update-btn {
  border: none !important;
  cursor: pointer !important;
  padding: 7px 11px !important;
  border-radius: 10px !important;
  background: linear-gradient(135deg, var(--primary-color) 0%, var(--bhp-primary-2) 100%) !important;
  color: #ffffff !important;
  font-family: inherit !important;
  font-size: 12px !important;
  font-weight: 700 !important;
  line-height: 1.2 !important;
  white-space: nowrap !important;
  box-shadow: 0 6px 14px -8px rgba(var(--primary-rgb), 0.65) !important;
  transition: transform 0.18s ease, filter 0.18s ease !important;
}
#boss-pro-panel .bhp-update-btn:hover {
  transform: translateY(-1px) !important;
  filter: brightness(1.05) !important;
}
#boss-pro-panel .bhp-update-btn:active {
  transform: translateY(0) !important;
  filter: brightness(0.98) !important;
}
#boss-pro-panel .bhp-update-dismiss {
  border: none !important;
  background: transparent !important;
  color: var(--bhp-text-3) !important;
  font-family: inherit !important;
  font-size: 10.5px !important;
  cursor: pointer !important;
  padding: 1px 4px !important;
  line-height: 1.4 !important;
}
#boss-pro-panel .bhp-update-dismiss:hover {
  color: var(--bhp-text) !important;
}
#boss-pro-panel .bhp-brand-ver {
  cursor: pointer !important;
  transition: background 0.18s ease, color 0.18s ease, box-shadow 0.18s ease !important;
}
#boss-pro-panel .bhp-brand-ver.has-update {
  color: var(--primary-color) !important;
  background: rgba(var(--primary-rgb), 0.14) !important;
  box-shadow: 0 4px 10px -6px rgba(var(--primary-rgb), 0.45), inset 0 1px 0 rgba(255, 255, 255, 0.75) !important;
}
#boss-pro-panel .bhp-footer {
  flex-wrap: wrap !important;
  row-gap: 4px !important;
}
/* 目标地区输入行与按地区顺序开关 */
.bhp-location-row {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-width: 0;
}
.bhp-location-row > .bhp-input {
  flex: 1 1 auto;
  min-width: 0;
}
.bhp-location-order {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
  user-select: none;
}
.bhp-location-order-text {
  font-size: 11px;
  font-weight: 700;
  color: var(--bhp-text-2, #334155);
  white-space: nowrap;
  cursor: pointer;
}
.bhp-location-order .toggle-container {
  flex-shrink: 0;
  margin: 0;
  gap: 0;
}
.bhp-location-order-hint {
  margin-top: 2px;
  line-height: 1.5;
}
/* ============ 运行状态 / 任务队列 / 人工接管 / 增强筛选 ============ */
#boss-pro-panel .bhp-console-head {
  flex-wrap: wrap;
  row-gap: 6px;
}
#boss-pro-panel .bhp-console-tools {
  gap: 4px;
}
#boss-pro-panel .bhp-log-search-input {
  width: 110px;
}
#boss-pro-panel .bhp-log-search-input:focus {
  width: 132px;
}
#boss-pro-panel .bhp-log-tool-btn {
  padding: 0 8px;
}
#boss-pro-panel .bhp-run-status {
  display: flex;
  align-items: center;
  gap: 9px;
  margin: 0 0 10px;
  padding: 9px 11px;
  border-radius: 14px;
  border: 1px solid rgba(148, 163, 184, 0.24);
  background: linear-gradient(135deg, rgba(255, 255, 255, 0.76), rgba(148, 163, 184, 0.1));
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.78), 0 8px 18px -16px rgba(15, 23, 42, 0.45);
}
#boss-pro-panel .bhp-run-status-dot {
  width: 9px;
  height: 9px;
  flex: 0 0 auto;
  border-radius: 50%;
  background: #94a3b8;
  box-shadow: 0 0 0 3px rgba(148, 163, 184, 0.2);
}
#boss-pro-panel .bhp-run-status.is-running {
  border-color: rgba(16, 185, 129, 0.28);
  background: linear-gradient(135deg, rgba(236, 253, 245, 0.9), rgba(var(--primary-rgb), 0.08));
}
#boss-pro-panel .bhp-run-status.is-running .bhp-run-status-dot {
  background: #10b981;
  box-shadow: 0 0 0 3px rgba(16, 185, 129, 0.22);
  animation: bhpRunPulse 1.6s ease-in-out infinite;
}
#boss-pro-panel .bhp-run-status.is-paused,
#boss-pro-panel .bhp-run-status.is-waiting,
#boss-pro-panel .bhp-run-status.is-cooldown {
  border-color: rgba(245, 158, 11, 0.34);
  background: linear-gradient(135deg, rgba(255, 251, 235, 0.92), rgba(245, 158, 11, 0.1));
}
#boss-pro-panel .bhp-run-status.is-paused .bhp-run-status-dot,
#boss-pro-panel .bhp-run-status.is-waiting .bhp-run-status-dot,
#boss-pro-panel .bhp-run-status.is-cooldown .bhp-run-status-dot {
  background: #f59e0b;
  box-shadow: 0 0 0 3px rgba(245, 158, 11, 0.22);
}
#boss-pro-panel .bhp-run-status.is-error {
  border-color: rgba(239, 68, 68, 0.32);
  background: linear-gradient(135deg, rgba(254, 242, 242, 0.92), rgba(239, 68, 68, 0.08));
}
#boss-pro-panel .bhp-run-status.is-error .bhp-run-status-dot {
  background: #ef4444;
  box-shadow: 0 0 0 3px rgba(239, 68, 68, 0.2);
}
#boss-pro-panel .bhp-run-status.is-done {
  border-color: rgba(var(--primary-rgb), 0.28);
  background: linear-gradient(135deg, rgba(239, 246, 255, 0.92), rgba(var(--primary-rgb), 0.1));
}
#boss-pro-panel .bhp-run-status.is-done .bhp-run-status-dot {
  background: var(--primary-color);
  box-shadow: 0 0 0 3px rgba(var(--primary-rgb), 0.2);
}
#boss-pro-panel .bhp-run-status-main {
  display: flex;
  flex-direction: column;
  gap: 2px;
  flex: 1 1 auto;
  min-width: 0;
}
#boss-pro-panel .bhp-run-status-text {
  font-size: 12.5px;
  font-weight: 800;
  line-height: 1.35;
  color: var(--bhp-text, #0f172a);
}
#boss-pro-panel .bhp-run-status-detail {
  font-size: 10.5px;
  line-height: 1.45;
  color: var(--bhp-text-3, #64748b);
  word-break: break-word;
}
#boss-pro-panel .bhp-run-status-badge {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  padding: 3px 8px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 800;
  line-height: 1.3;
  color: var(--primary-color);
  background: rgba(var(--primary-rgb), 0.12);
  border: 1px solid rgba(var(--primary-rgb), 0.16);
  white-space: nowrap;
}
#boss-pro-panel .bhp-run-status.is-error .bhp-run-status-badge {
  color: #b91c1c;
  background: rgba(239, 68, 68, 0.12);
  border-color: rgba(239, 68, 68, 0.18);
}
#boss-pro-panel .bhp-run-status.is-paused .bhp-run-status-badge,
#boss-pro-panel .bhp-run-status.is-waiting .bhp-run-status-badge,
#boss-pro-panel .bhp-run-status.is-cooldown .bhp-run-status-badge {
  color: #b45309;
  background: rgba(245, 158, 11, 0.14);
  border-color: rgba(245, 158, 11, 0.2);
}
@keyframes bhpRunPulse {
  0%, 100% { transform: scale(1); opacity: 1; }
  50% { transform: scale(1.22); opacity: 0.72; }
}
#boss-pro-panel .bhp-filter-toggles {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 7px 8px;
  margin-top: 10px;
}
#boss-pro-panel .bhp-option-switch {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 8px 4px 6px;
  border-radius: 999px;
  border: 1px solid rgba(148, 163, 184, 0.22);
  background: rgba(255, 255, 255, 0.52);
}
#boss-pro-panel .bhp-option-switch .toggle-container {
  margin: 0;
  gap: 0;
}
#boss-pro-panel .bhp-option-switch-text {
  font-size: 11px;
  font-weight: 700;
  color: var(--bhp-text-2, #334155);
  white-space: nowrap;
  cursor: pointer;
  user-select: none;
}
#boss-pro-panel .bhp-queue-panel {
  margin-top: 10px;
  padding: 10px 11px;
  border-radius: 14px;
  border: 1px solid rgba(var(--primary-rgb), 0.16);
  background: linear-gradient(135deg, rgba(255, 255, 255, 0.72), rgba(var(--primary-rgb), 0.06));
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.75);
}
#boss-pro-panel .bhp-queue-head {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
#boss-pro-panel .bhp-queue-title {
  font-size: 12px;
  font-weight: 800;
  color: var(--bhp-text, #0f172a);
}
#boss-pro-panel .bhp-queue-summary {
  font-size: 10.5px;
  font-weight: 700;
  color: var(--primary-color);
  background: rgba(var(--primary-rgb), 0.1);
  padding: 2px 7px;
  border-radius: 999px;
  line-height: 1.4;
}
#boss-pro-panel .bhp-queue-summary.is-waiting {
  color: #b45309;
  background: rgba(245, 158, 11, 0.15);
}
#boss-pro-panel .bhp-queue-summary.is-done {
  color: #047857;
  background: rgba(16, 185, 129, 0.14);
}
#boss-pro-panel .bhp-queue-reset {
  margin-left: auto;
  border: none;
  background: transparent;
  padding: 2px 4px;
  color: var(--bhp-text-3, #64748b);
  font-family: inherit;
  font-size: 10.5px;
  font-weight: 600;
  cursor: pointer;
}
#boss-pro-panel .bhp-queue-reset:hover {
  color: #dc2626;
}
#boss-pro-panel .bhp-queue-reset:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
#boss-pro-panel .bhp-queue-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 8px;
}
#boss-pro-panel .bhp-queue-empty {
  font-size: 10.5px;
  line-height: 1.5;
  color: var(--bhp-text-3, #64748b);
}
#boss-pro-panel .bhp-queue-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 100%;
  padding: 4px 8px;
  border-radius: 10px;
  border: 1px solid rgba(148, 163, 184, 0.24);
  background: rgba(255, 255, 255, 0.64);
  font-size: 10.5px;
  line-height: 1.3;
}
#boss-pro-panel .bhp-queue-chip-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #94a3b8;
  flex: 0 0 auto;
}
#boss-pro-panel .bhp-queue-chip-name {
  font-weight: 800;
  color: var(--bhp-text, #0f172a);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 110px;
}
#boss-pro-panel .bhp-queue-chip-meta {
  color: var(--bhp-text-3, #64748b);
  white-space: nowrap;
}
#boss-pro-panel .bhp-queue-chip.is-current {
  border-color: rgba(var(--primary-rgb), 0.34);
  background: rgba(var(--primary-rgb), 0.08);
  box-shadow: 0 4px 12px -10px rgba(var(--primary-rgb), 0.7);
}
#boss-pro-panel .bhp-queue-chip.is-current .bhp-queue-chip-dot {
  background: var(--primary-color);
  box-shadow: 0 0 0 2px rgba(var(--primary-rgb), 0.18);
}
#boss-pro-panel .bhp-queue-chip.is-done .bhp-queue-chip-dot {
  background: #10b981;
}
#boss-pro-panel .bhp-queue-chip.is-waiting {
  border-color: rgba(245, 158, 11, 0.36);
  background: rgba(255, 251, 235, 0.82);
}
#boss-pro-panel .bhp-queue-chip.is-waiting .bhp-queue-chip-dot {
  background: #f59e0b;
}
#boss-pro-panel .bhp-queue-chip.is-waiting .bhp-queue-chip-meta {
  color: #b45309;
  font-weight: 700;
}
#boss-pro-panel .bhp-queue-hint {
  margin-top: 7px;
  font-size: 10px;
  line-height: 1.5;
  color: var(--bhp-text-3, #64748b);
}
#boss-pro-panel .bhp-takeover-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 10px;
  padding: 8px 10px;
  border-radius: 12px;
  border: 1px solid rgba(var(--primary-rgb), 0.16);
  background: linear-gradient(135deg, rgba(255, 255, 255, 0.7), rgba(var(--primary-rgb), 0.06));
}
#boss-pro-panel .bhp-takeover-status {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 10.5px;
  line-height: 1.45;
  color: var(--bhp-text-2, #334155);
  font-weight: 600;
  word-break: break-word;
}
#boss-pro-panel .bhp-takeover-status.is-taken {
  color: #b45309;
}
#boss-pro-panel .bhp-takeover-btn {
  flex: 0 0 auto;
  border: none;
  border-radius: 9px;
  padding: 6px 9px;
  font-family: inherit;
  font-size: 10.5px;
  font-weight: 800;
  line-height: 1.25;
  cursor: pointer;
  color: #ffffff;
  background: linear-gradient(135deg, var(--primary-color) 0%, var(--bhp-primary-2) 100%);
  box-shadow: 0 5px 12px -8px rgba(var(--primary-rgb), 0.65);
  white-space: nowrap;
}
#boss-pro-panel .bhp-takeover-btn.is-taken {
  color: #92400e;
  background: rgba(245, 158, 11, 0.16);
  border: 1px solid rgba(245, 158, 11, 0.28);
  box-shadow: none;
}

/* ============ VIP 锁定与下拉浮层修复 ============ */
.bhp-vip-tag {
  display: inline-flex;
  align-items: center;
  margin-left: 6px;
  padding: 1px 6px;
  border-radius: 999px;
  background: linear-gradient(135deg, #fef3c7, #fde68a);
  color: #92400e;
  font-size: 10px;
  font-weight: 800;
  line-height: 1.5;
  vertical-align: middle;
  letter-spacing: 0.04em;
  white-space: nowrap;
}
.bhp-field.is-vip-locked,
.setting-item.is-vip-locked {
  cursor: pointer;
  position: relative;
}
.bhp-field.is-vip-locked::after,
.setting-item.is-vip-locked::after {
  content: "";
  position: absolute;
  inset: 0;
  z-index: 20;
  cursor: pointer;
  border-radius: inherit;
}
.bhp-field.is-vip-locked .bhp-field-label {
  opacity: 0.72;
}
.bhp-field.is-vip-locked .bhp-input,
.bhp-field.is-vip-locked .bhp-select,
.setting-item.is-vip-locked .bhp-input,
.setting-item.is-vip-locked .bhp-select,
.setting-item.is-vip-locked .bhp-textarea,
.bhp-field .bhp-input.is-locked,
.bhp-field .bhp-select.is-locked,
.bhp-input.is-locked,
.bhp-select.is-locked,
.bhp-textarea.is-locked {
  opacity: 0.55 !important;
  cursor: not-allowed !important;
}
.setting-item.is-vip-locked {
  cursor: pointer;
}
.setting-item.is-vip-locked .setting-item-title,
.setting-item.is-vip-locked .setting-item-desc {
  opacity: 0.78;
}
.setting-item.is-vip-locked .bhp-chip {
  opacity: 0.45 !important;
  cursor: not-allowed !important;
}
.setting-item.is-vip-locked .toggle-switch,
.setting-item.is-vip-locked .select-header {
  opacity: 0.55;
  cursor: not-allowed !important;
}
#boss-settings-dialog .setting-item.is-dropdown-open,
#boss-settings-dialog .setting-item:has(#recruiter-status-select.open) {
  position: relative !important;
  z-index: 60 !important;
}
#recruiter-status-select.open-up .select-options {
  top: auto !important;
  bottom: calc(100% + 6px) !important;
}

`;

  // 省级行政区 -> 地级行政区（用于「输入省份也能匹配到省内城市」）
  const PROVINCE_CITY_MAP = {
    "北京": ["北京"],
    "天津": ["天津"],
    "上海": ["上海"],
    "重庆": ["重庆"],
    "河北": ["石家庄", "唐山", "秦皇岛", "邯郸", "邢台", "保定", "张家口", "承德", "沧州", "廊坊", "衡水"],
    "山西": ["太原", "大同", "阳泉", "长治", "晋城", "朔州", "晋中", "运城", "忻州", "临汾", "吕梁"],
    "内蒙古": ["呼和浩特", "包头", "乌海", "赤峰", "通辽", "鄂尔多斯", "呼伦贝尔", "巴彦淖尔", "乌兰察布", "兴安盟", "锡林郭勒", "阿拉善"],
    "辽宁": ["沈阳", "大连", "鞍山", "抚顺", "本溪", "丹东", "锦州", "营口", "阜新", "辽阳", "盘锦", "铁岭", "朝阳", "葫芦岛"],
    "吉林": ["长春", "吉林", "四平", "辽源", "通化", "白山", "松原", "白城", "延边"],
    "黑龙江": ["哈尔滨", "齐齐哈尔", "鸡西", "鹤岗", "双鸭山", "大庆", "伊春", "佳木斯", "七台河", "牡丹江", "黑河", "绥化", "大兴安岭"],
    "江苏": ["南京", "无锡", "徐州", "常州", "苏州", "南通", "连云港", "淮安", "盐城", "扬州", "镇江", "泰州", "宿迁"],
    "浙江": ["杭州", "宁波", "温州", "嘉兴", "湖州", "绍兴", "金华", "衢州", "舟山", "台州", "丽水"],
    "安徽": ["合肥", "芜湖", "蚌埠", "淮南", "马鞍山", "淮北", "铜陵", "安庆", "黄山", "滁州", "阜阳", "宿州", "六安", "亳州", "池州", "宣城"],
    "福建": ["福州", "厦门", "莆田", "三明", "泉州", "漳州", "南平", "龙岩", "宁德"],
    "江西": ["南昌", "景德镇", "萍乡", "九江", "新余", "鹰潭", "赣州", "吉安", "宜春", "抚州", "上饶"],
    "山东": ["济南", "青岛", "淄博", "枣庄", "东营", "烟台", "潍坊", "济宁", "泰安", "威海", "日照", "临沂", "德州", "聊城", "滨州", "菏泽"],
    "河南": ["郑州", "开封", "洛阳", "平顶山", "安阳", "鹤壁", "新乡", "焦作", "濮阳", "许昌", "漯河", "三门峡", "南阳", "商丘", "信阳", "周口", "驻马店", "济源"],
    "湖北": ["武汉", "黄石", "十堰", "宜昌", "襄阳", "鄂州", "荆门", "孝感", "荆州", "黄冈", "咸宁", "随州", "恩施", "仙桃", "潜江", "天门", "神农架"],
    "湖南": ["长沙", "株洲", "湘潭", "衡阳", "邵阳", "岳阳", "常德", "张家界", "益阳", "郴州", "永州", "怀化", "娄底", "湘西"],
    "广东": ["广州", "韶关", "深圳", "珠海", "汕头", "佛山", "江门", "湛江", "茂名", "肇庆", "惠州", "梅州", "汕尾", "河源", "阳江", "清远", "东莞", "中山", "潮州", "揭阳", "云浮"],
    "广西": ["南宁", "柳州", "桂林", "梧州", "北海", "防城港", "钦州", "贵港", "玉林", "百色", "贺州", "河池", "来宾", "崇左"],
    "海南": ["海口", "三亚", "三沙", "儋州"],
    "四川": ["成都", "自贡", "攀枝花", "泸州", "德阳", "绵阳", "广元", "遂宁", "内江", "乐山", "南充", "眉山", "宜宾", "广安", "达州", "雅安", "巴中", "资阳", "阿坝", "甘孜", "凉山"],
    "贵州": ["贵阳", "六盘水", "遵义", "安顺", "毕节", "铜仁", "黔西南", "黔东南", "黔南"],
    "云南": ["昆明", "曲靖", "玉溪", "保山", "昭通", "丽江", "普洱", "临沧", "楚雄", "红河", "文山", "西双版纳", "大理", "德宏", "怒江", "迪庆"],
    "西藏": ["拉萨", "日喀则", "昌都", "林芝", "山南", "那曲", "阿里"],
    "陕西": ["西安", "铜川", "宝鸡", "咸阳", "渭南", "延安", "汉中", "榆林", "安康", "商洛"],
    "甘肃": ["兰州", "嘉峪关", "金昌", "白银", "天水", "武威", "张掖", "平凉", "酒泉", "庆阳", "定西", "陇南", "临夏", "甘南"],
    "青海": ["西宁", "海东", "海北", "黄南", "海南州", "果洛", "玉树", "海西"],
    "宁夏": ["银川", "石嘴山", "吴忠", "固原", "中卫"],
    "新疆": ["乌鲁木齐", "克拉玛依", "吐鲁番", "哈密", "昌吉", "博尔塔拉", "巴音郭楞", "阿克苏", "克孜勒苏", "喀什", "和田", "伊犁", "塔城", "阿勒泰"],
    "香港": ["香港"],
    "澳门": ["澳门"],
    "台湾": ["台北", "新北", "桃园", "台中", "台南", "高雄", "基隆", "新竹", "嘉义"]
  };

  const splitKeywords = (value) =>
    String(value || "")
      .toLowerCase()
      .split(/[,，]/)
      .map((keyword) => keyword.trim())
      .filter(Boolean);

  const normalizeRegionName = (value) => {
    let region = String(value || "")
      .trim()
      .toLowerCase()
      .replace(/\s+/g, "");
    let previous;
    do {
      previous = region;
      region = region
        .replace(/(特别行政区|自治区|自治州|地区|省|市|盟|县|区)$/g, "")
        .replace(/(壮族|回族|维吾尔)$/g, "");
    } while (region && region !== previous);
    return region;
  };

  const locationMatches = (keyword, locationText) => {
    const location = String(locationText || "")
      .toLowerCase()
      .replace(/\s+/g, "");
    const rawKeyword = String(keyword || "")
      .trim()
      .toLowerCase();
    if (!location || !rawKeyword) return false;

    const region = normalizeRegionName(rawKeyword);
    const cities = PROVINCE_CITY_MAP[region] || PROVINCE_CITY_MAP[rawKeyword];
    if (cities) {
      if (cities.some((city) => location.includes(city.toLowerCase()))) {
        return true;
      }
      // 地址中直接写了省份（如「四川省」「北京·朝阳区」）
      return (
        location.includes(`${region}省`) ||
        location.startsWith(`${region}·`) ||
        location.split(/[·\s]/).includes(region)
      );
    }

    return (
      location.includes(rawKeyword) || (!!region && location.includes(region))
    );
  };

  const LOCATION_CITY_LIST = (() => {
    const cities = [];
    Object.values(PROVINCE_CITY_MAP).forEach((list) => {
      (list || []).forEach((city) => {
        if (city && !cities.includes(city)) cities.push(city);
      });
    });
    return cities.sort((a, b) => b.length - a.length);
  })();

  const cleanLocationText = (value) =>
    String(value || "")
      .replace(/[\u200B-\u200D\uFEFF]/g, "")
      .replace(/[\u00A0\u3000]/g, " ")
      .replace(/\s+/g, " ")
      .trim();

  const extractRegionFromText = (value) => {
    const text = cleanLocationText(value).replace(/[·•・]/g, "·");
    if (!text || text === "未知" || text === "未知地区") return "";
    const isTagToken = (token) =>
      /^(\d+(?:\.\d+)?(?:[-~至]\d+(?:\.\d+)?)?年|应届|在校|本科|大专|硕士|博士|学历|经验|不限|全职|兼职|实习)/.test(token);
    const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    for (const city of LOCATION_CITY_LIST) {
      if (!text.includes(city)) continue;
      const re = new RegExp(`${escapeRegExp(city)}(?:市)?[·\\s\\-/]*([\\u4e00-\\u9fa5]{2,8}(?:新区|区|县|市|旗|镇))`);
      const m = text.match(re);
      if (m && m[1] && !m[1].includes(city) && !/^(市|区|县)/.test(m[1])) {
        return `${city.replace(/市$/, "")}·${m[1]}`;
      }
      return city;
    }
    const parts = text.split(/[·|/\s,，]+/).map((part) => part.trim()).filter(Boolean);
    if (parts.length >= 2) {
      const first = parts[0];
      const second = parts[1];
      const firstLooksPlace =
        /^[\u4e00-\u9fa5]{2,8}$/.test(first) &&
        !/(公司|集团|有限|招聘|科技|信息|网络|中心|工作室)/.test(first) &&
        !isTagToken(first);
      const secondIsDistrict = /^[\u4e00-\u9fa5]{2,10}(?:新区|区|县|市|旗|镇)$/.test(second);
      if (firstLooksPlace && secondIsDistrict) return `${first}·${second}`;
      if (firstLooksPlace && isTagToken(second)) return first;
    }
    const district = text.match(/[\u4e00-\u9fa5]{2,10}(?:新区|区|县|旗|镇)/);
    if (district) return district[0];
    if (text.length <= 24 && /^[\u4e00-\u9fa5·]+$/.test(text)) return text;
    return "";
  };

  const composeLocation = ({
    explicit = "",
    city = "",
    area = "",
    business = "",
    fallback = "",
  } = {}) => {
    const c = cleanLocationText(city);
    const a = cleanLocationText(area);
    const b = cleanLocationText(business);
    let structured = "";
    if (c) {
      const extra = a || b;
      if (extra) {
        if (extra.includes(c)) structured = extractRegionFromText(extra) || extra;
        else structured = `${c}·${extra}`;
      } else {
        structured = c;
      }
    } else if (a || b) {
      structured = extractRegionFromText(a || b) || a || b;
    }
    const explicitClean = cleanLocationText(explicit);
    const explicitRegion = explicitClean
      ? extractRegionFromText(explicitClean) || explicitClean.slice(0, 30)
      : "";
    if (structured && explicitRegion) {
      if (
        explicitRegion.length > structured.length &&
        (!c || explicitRegion.includes(c.replace(/市$/, "")))
      ) {
        return explicitRegion;
      }
      return structured;
    }
    if (structured) return structured;
    if (explicitRegion) return explicitRegion;
    const fallbackClean = cleanLocationText(fallback);
    if (fallbackClean) return extractRegionFromText(fallbackClean) || "";
    return "";
  };

  const parseSalaryText = (text) => {
    const salary = String(text || "")
      .replace(/[\uff10-\uff19]/g, (char) =>
        String.fromCharCode(char.charCodeAt(0) - 65248)
      )
      .replace(/[\u200B-\u200D\uFEFF]/g, "")
      .replace(/[￥¥]/g, "")
      .replace(/[\u00A0\u3000]/g, " ")
      .replace(/\s+/g, "")
      .replace(/[·•・]/g, "·");
    if (
      !salary ||
      /[\ue000-\uf8ff]/.test(salary) ||
      salary.includes("面议")
    ) {
      return null;
    }

    const convert = (value, unit) => {
      if (/万|W|w/.test(unit)) return value * 10;
      if (unit.includes("天") || unit.includes("日")) {
        return (value * 21.75) / 1000;
      }
      if (unit.includes("月") || unit === "元") return value / 1000;
      return value;
    };

    // 日薪格式：200-300元/天、￥150-200/天、150-200/天、150元/天、180/天、日薪150-200、每天200元
    const dailyPatterns = [
      /(\d+(?:\.\d+)?)(?:元)?(?:[-~—–至](\d+(?:\.\d+)?))?(?:元)?(?:\/|每)(?:天|日|一日)/,
      /日薪(\d+(?:\.\d+)?)(?:[-~—–至](\d+(?:\.\d+)?))?/,
      /(?:每天|每日)(\d+(?:\.\d+)?)(?:[-~—–至](\d+(?:\.\d+)?))?(?:元)?/,
    ];
    for (const pattern of dailyPatterns) {
      const daily = salary.match(pattern);
      if (daily) {
        const dayMin = parseFloat(daily[1]);
        const dayMax = daily[2] ? parseFloat(daily[2]) : dayMin;
        const min = convert(dayMin, "元/天");
        const max = convert(dayMax, "元/天");
        if (
          Number.isFinite(min) &&
          Number.isFinite(max) &&
          min > 0 &&
          max > 0
        ) {
          return { min: Math.min(min, max), max: Math.max(min, max) };
        }
      }
    }

    const unitPattern = "(K|k|千|万|W|w|元\\/天|元\\/月|元)";
    const range = salary.match(
      new RegExp(
        `(\\d+(?:\\.\\d+)?)${unitPattern}?[-~—–至](\\d+(?:\\.\\d+)?)${unitPattern}?`
      )
    );
    if (range) {
      const unit = range[4] || range[2] || "K";
      const min = convert(parseFloat(range[1]), unit);
      const max = convert(parseFloat(range[3]), unit);
      return { min: Math.min(min, max), max: Math.max(min, max) };
    }

    const single = salary.match(new RegExp(`(\\d+(?:\\.\\d+)?)${unitPattern}`));
    if (single) {
      const value = convert(parseFloat(single[1]), single[2]);
      if (!Number.isFinite(value) || value <= 0) return null;
      if (salary.includes("以上") || salary.includes("起")) {
        return { min: value, max: Number.POSITIVE_INFINITY };
      }
      if (salary.includes("以下") || salary.includes("以内")) {
        return { min: 0, max: value };
      }
      return { min: value, max: value };
    }

    return null;
  };

  const parseSalaryInput = (value) => {
    const raw = String(value || "")
      .trim()
      .toLowerCase();
    if (!raw) return null;
    const number = parseFloat(raw);
    if (!Number.isFinite(number) || number <= 0) return null;
    return /万|w/.test(raw) ? number * 10 : number;
  };

  const salaryMatches = (salaryText, minK, maxK) => {
    if (minK == null && maxK == null) return true;
    const parsed = parseSalaryText(salaryText);
    if (!parsed) return false;
    if (minK != null && parsed.max < minK) return false;
    if (maxK != null && parsed.min > maxK) return false;
    return true;
  };

  const getRecruiterStatusLevel = (text) => {
    const status = String(text || "").replace(/\s+/g, "");
    if (!status || status === "未知") return -1;
    if (/在线/.test(status)) return 0;
    if (/刚刚/.test(status)) return 1;
    if (/今日|今天/.test(status)) return 2;
    if (/昨日|昨天/.test(status)) return 3;
    if (/3日|三日|3天/.test(status)) return 4;
    if (/本周|这周|一周|7日|7天|周内|2周|两周/.test(status)) return 5;
    if (/本月|这个月|一月|30日|30天|月内|4周/.test(status)) return 6;
    if (/半年|6个月|180天/.test(status)) return 7;
    return -1;
  };

  const recruiterStatusMatches = (selectedStatuses, actualStatus) => {
    if (
      !Array.isArray(selectedStatuses) ||
      selectedStatuses.length === 0 ||
      selectedStatuses.includes("不限")
    ) {
      return true;
    }
    const actualLevel = getRecruiterStatusLevel(actualStatus);
    if (actualLevel < 0) return false;
    return selectedStatuses.some((status) => {
      const level = getRecruiterStatusLevel(status);
      return level >= 0 && actualLevel <= level;
    });
  };

  // 当列表接口没有拦截到时，尝试从卡片绑定的 Vue/React 组件数据里读取明文薪资和 HR 状态
  const extractJobCardComponentMeta = (card) => {
    if (!card) return null;

    const nodes = [
      card,
      card.firstElementChild,
      card.querySelector?.(".job-salary"),
      card.querySelector?.("a.job-name"),
    ].filter(Boolean);

    for (const node of nodes) {
      let keys = [];
      try {
        keys = Object.keys(node || {});
      } catch (e) {
        continue;
      }

      for (const key of keys) {
        if (
          !/^__(reactFiber|reactInternalInstance|vueParentComponent|vue__)/.test(
            key
          ) &&
          key !== "__vueParentComponent" &&
          key !== "__vue__"
        ) {
          continue;
        }

        let current = null;
        try {
          current = node[key];
        } catch (e) {
          current = null;
        }

        for (let depth = 0; depth < 12 && current; depth++) {
          let props = null;
          try {
            props =
              current.memoizedProps ||
              current.pendingProps ||
              current.props ||
              current.$props ||
              current.data ||
              current.ctx ||
              null;
          } catch (e) {
            props = null;
          }

          const candidates = [
            props?.data,
            props?.job,
            props?.jobInfo,
            props?.item,
            props,
            current?.data,
            current?.ctx?.data,
            current?.ctx?.job,
            current?.ctx?.jobInfo,
          ].filter((value) => value && typeof value === "object");

          for (const value of candidates) {
            try {
              const jobInfo = value.jobInfo || {};
              const bossInfo = value.bossInfo || {};
              const jobId = String(
                value.encryptJobId ||
                  value.encryptId ||
                  value.jobId ||
                  jobInfo.encryptId ||
                  ""
              );
              const securityId = String(
                value.securityId || jobInfo.securityId || ""
              );
              const salary = String(
                value.salaryDesc ||
                  value.jobSalary ||
                  jobInfo.salaryDesc ||
                  ""
              ).trim();
              const activeDesc = String(
                value.activeTimeDesc ||
                  value.hrActiveTimeDesc ||
                  value.bossActiveTimeDesc ||
                  bossInfo.activeTimeDesc ||
                  ""
              ).trim();
              const bossOnline =
                value.bossOnline === true ||
                value.bossOnline === 1 ||
                bossInfo.bossOnline === true ||
                bossInfo.bossOnline === 1;
              const cityName = String(
                value.cityName || value.city || value.workCity || value.jobCity ||
                  value.cityNameStr || value.locationCity || value.workCityName ||
                  jobInfo.cityName || jobInfo.city || jobInfo.workCity ||
                  jobInfo.jobCity || jobInfo.cityNameStr || jobInfo.locationCity || ""
              ).trim();
              const areaDistrict = String(
                value.areaDistrict || value.districtName || value.district ||
                  value.areaName || value.cityDistrict || value.workArea ||
                  jobInfo.areaDistrict || jobInfo.districtName || jobInfo.district ||
                  jobInfo.areaName || jobInfo.cityDistrict || jobInfo.workArea || ""
              ).trim();
              const businessDistrict = String(
                value.businessDistrict || value.businessDistrictName || value.businessArea ||
                  jobInfo.businessDistrict || jobInfo.businessDistrictName || jobInfo.businessArea || ""
              ).trim();
              const explicitLocation = String(
                value.locationText || value.locationName || value.workAddress ||
                  value.address || value.jobAddress || value.workLocation ||
                  jobInfo.locationText || jobInfo.locationName || jobInfo.workAddress ||
                  jobInfo.address || jobInfo.jobAddress || jobInfo.workLocation || ""
              ).trim();
              const goldHunter =
                value.goldHunter === true ||
                value.goldHunter === 1 ||
                bossInfo.goldHunter === 1;
              const labelSource =
                [
                  value.jobLabels,
                  value.labels,
                  jobInfo.jobLabels,
                  jobInfo.labels,
                ].find((item) => Array.isArray(item)) || [];
              const jobLabels = labelSource
                .map((label) => String(label || "").trim())
                .filter(Boolean)
                .slice(0, 12);
              const experienceText = String(
                value.experienceDesc ||
                  value.workExp ||
                  value.workExperience ||
                  jobInfo.experienceDesc ||
                  jobInfo.workExp ||
                  jobInfo.workExperience ||
                  jobInfo.experience ||
                  ""
              ).trim();
              const educationText = String(
                value.degreeDesc ||
                  value.eduLevel ||
                  value.education ||
                  jobInfo.degreeDesc ||
                  jobInfo.eduLevel ||
                  jobInfo.education ||
                  jobInfo.degree ||
                  ""
              ).trim();

              if (!jobId && !securityId && !salary && !activeDesc) {
                continue;
              }

              return {
                jobId,
                securityId,
                salary,
                activeText: bossOnline ? "在线" : activeDesc,
                cityName,
                areaDistrict,
                businessDistrict,
                locationText: composeLocation({
                  explicit: explicitLocation,
                  city: cityName,
                  area: areaDistrict,
                  business: businessDistrict,
                }),
                bossOnline,
                goldHunter,
                jobLabels,
                experienceText,
                educationText,
                source: "component",
              };
            } catch (e) {
              // 忽略组件数据结构异常
            }
          }

          try {
            current =
              current.return ||
              current.parent ||
              current._ ||
              current.$parent ||
              null;
          } catch (e) {
            current = null;
          }
        }
      }
    }

    return null;
  };

  const getStoredJSON = (key, defaultValue) => {
    try {
      const val = localStorage.getItem(key);
      return val ? JSON.parse(val) : defaultValue;
    } catch (e) {
      console.error(`Error parsing ${key}:`, e);
      return defaultValue;
    }
  };

  const state = {
    isRunning: false,
    currentIndex: 0,
    limitReached: false,
    riskPause: null,
    riskPending: "",
    scheduleLogged: false,
    scheduleWaitKey: "",
    autoShutdownTriggered: false,
    queueActiveCity: "",
    queueWaitingCity: "",

    includeKeywords: [],
    excludeKeywords: [],
    detailExcludeKeywords: [],
    companyIncludeKeywords: [],
    companyExcludeKeywords: [],
    tagIncludeKeywords: [],
    tagExcludeKeywords: [],
    locationKeywords: [],
    locationOrderEnabled: true,
    resumeEnabled: true,
    onlineFirst: true,
    matchSortEnabled: true,
    salaryMin: null,
    salaryMax: null,

    stats: {
      scanned: 0,
      matched: 0,
      success: 0,
      skipped: 0,
      failed: 0
    },

    jobList: [],

    ui: {
      isMinimized: false,
      theme: localStorage.getItem("theme") || "light",
    },

    resumeLibrary: (() => {
      const stored = getStoredJSON("resumeLibrary", []);
      return Array.isArray(stored) ? stored : [];
    })(),

    hrInteractions: {
      processedHRs: new Set(getStoredJSON("processedHRs", [])),
      sentGreetingsHRs: new Set(getStoredJSON("sentGreetingsHRs", [])),
      sentResumeHRs: new Set(getStoredJSON("sentResumeHRs", [])),
      sentImageResumeHRs: new Set(getStoredJSON("sentImageResumeHRs", [])),
    },

    ai: {
      replyCount: getStoredJSON("aiReplyCount", 0),
      lastAiDate: localStorage.getItem("lastAiDate") || "",
      useAiReply: true,
    },

    settings: {
      useAutoSendResume: getStoredJSON("useAutoSendResume", false),
      actionDelays: {
        click: parseInt(localStorage.getItem("clickDelay") || "130"),
      },
      ai: loadAISettingsFromStorage(),
      autoReply: getStoredJSON("autoReply", false),
      dynamicGreeting: getStoredJSON("dynamicGreeting", true),
      autoResumeOnMention: getStoredJSON("autoResumeOnMention", true),
      dedupeCompanies: getStoredJSON("dedupeCompanies", true),
      humanizeMode: getStoredJSON("humanizeMode", true),
      officialExperience: localStorage.getItem("officialExperience") || "不限",
      officialEducation: localStorage.getItem("officialEducation") || "不限",
      useAutoSendImageResume: getStoredJSON("useAutoSendImageResume", false),
      imageResumeData: localStorage.getItem("imageResumeData") || null,
      communicationMode:
        localStorage.getItem("communicationMode") || "new-only",
      desktopNotify: localStorage.getItem("desktopNotify") !== "false",
      autoTakeoverOnKeyMessage:
        localStorage.getItem("autoTakeoverOnKeyMessage") !== "false",
      recruiterActivityStatus: getStoredJSON(
        "recruiterActivityStatus",
        ["不限"]
      ),
      excludeHeadhunters: getStoredJSON("excludeHeadhunters", false),
      imageResumes: getStoredJSON("imageResumes", []),
      greetingsList: getStoredJSON("greetingsList", [
        { id: "1", content: "您好！我对这个岗位很感兴趣，期待有机会和您进一步沟通。" },
        { id: "2", content: "您好，我有相关岗位的实践经验和扎实的专业基础，学习能力强、上手快，希望能加入贵团队长期发展。" },
        { id: "3", content: "您好，我熟练掌握岗位所需的相关工具与技能，做事踏实、执行力强，期待能有机会向您详细介绍。" },
        { id: "4", content: "您好，感谢您查看我的信息，期待您的回复，祝工作顺利！" }
      ]),
    },

    activation: {
      isActivated: false,
      activationCode: localStorage.getItem("activationCode") || "",
      cardKey: localStorage.getItem("cardKey") || "",
      activatedAt: localStorage.getItem("activationDate") || "",
      plan: localStorage.getItem("activationPlan") || "permanent",
      expiresAt: localStorage.getItem("activationExpiresAt") || "",
      expiredAt: "",
    },

    comments: {
      currentCompanyName: "",
      commentsList: [],
      isLoading: false,
      isCommentMode: false,
    },

    securityIdCache: new Map(),
  };

  // 清理旧版本遗留在本地的原作者默认自我介绍（含原作者姓名 / GitHub / Docker 地址）
  (function migrateLegacyGreetings() {
    const legacyPattern =
      /江西科技师范大学|个人 GitHub：|hub\.docker\.com\/repository\/docker\//i;
    const defaultGreetings = [
      { id: "1", content: "您好！我对这个岗位很感兴趣，期待有机会和您进一步沟通。" },
      { id: "2", content: "您好，我有相关岗位的实践经验和扎实的专业基础，学习能力强、上手快，希望能加入贵团队长期发展。" },
      { id: "3", content: "您好，我熟练掌握岗位所需的相关工具与技能，做事踏实、执行力强，期待能有机会向您详细介绍。" },
      { id: "4", content: "您好，感谢您查看我的信息，期待您的回复，祝工作顺利！" },
    ];
    const storedGreetings = getStoredJSON("greetingsList", null);
    if (!Array.isArray(storedGreetings)) return;
    const cleaned = storedGreetings.filter(
      (item) => !legacyPattern.test(String(item?.content || ""))
    );
    if (cleaned.length === storedGreetings.length) return;
    state.settings.greetingsList = cleaned.length
      ? cleaned
      : defaultGreetings;
    try {
      localStorage.setItem(
        "greetingsList",
        JSON.stringify(state.settings.greetingsList)
      );
    } catch (e) {
      // 忽略存储异常
    }
  })();

  const elements = {
    panel: null,
    controlBtn: null,
    log: null,
    includeInput: null,
    excludeInput: null,
    detailExcludeInput: null,
    companyIncludeInput: null,
    companyExcludeInput: null,
    tagIncludeInput: null,
    tagExcludeInput: null,
    locationInput: null,
    locationOrderInput: null,
    resumeEnabledInput: null,
    onlineFirstInput: null,
    matchSortInput: null,
    salaryMinInput: null,
    salaryMaxInput: null,
    statValues: null,
    dailyApplyText: null,
    apiCacheText: null,
    miniIcon: null,
    logSearchInput: null,
    logCopyBtn: null,
    logExportBtn: null,
    logExpandBtn: null,
    logConsoleState: null,
    runStatusBar: null,
    runStatusText: null,
    runStatusDetail: null,
    runStatusBadge: null,
    queuePanel: null,
    queueList: null,
    queueSummary: null,
    queueResetBtn: null,
    takeoverStatusText: null,
    takeoverBtn: null,
  };

  const FILTER_STORAGE_KEY = "jobFilterPreferences";
  const DAILY_APPLY_COUNT_KEY = "dailyApplyCount";
  const DAILY_APPLY_DATE_KEY = "dailyApplyDate";

  function isVipActive() {
    return !!(state.activation && state.activation.isActivated);
  }

  function markVipLockedField(fieldEl, controlEl, featureName) {
    const label = fieldEl ? fieldEl.querySelector(".bhp-field-label") : null;
    if (label && !label.querySelector(".bhp-vip-tag")) {
      const tag = document.createElement("span");
      tag.className = "bhp-vip-tag";
      tag.textContent = "VIP";
      label.appendChild(tag);
    }
    if (controlEl) {
      controlEl.disabled = true;
      controlEl.classList.add("is-locked");
      controlEl.title = `${featureName}为 VIP 专属，开通后可用`;
    }
    if (!fieldEl) return;
    fieldEl.classList.add("is-vip-locked");
    fieldEl.title = `${featureName}为 VIP 专属，开通后可用`;
    fieldEl.addEventListener(
      "click",
      (event) => {
        if (isVipActive()) return;
        event.preventDefault();
        event.stopPropagation();
        showActivationDialog();
      },
      true
    );
  }

  function markVipLockedSetting(settingEl, featureName) {
    if (!settingEl) return;
    settingEl.classList.add("is-vip-locked");
    const title = settingEl.querySelector(".setting-item-title");
    if (title && !title.querySelector(".bhp-vip-tag")) {
      const tag = document.createElement("span");
      tag.className = "bhp-vip-tag";
      tag.textContent = "VIP";
      title.appendChild(tag);
    }
    settingEl
      .querySelectorAll("input, select, textarea, button")
      .forEach((el) => {
        el.disabled = true;
        el.classList.add("is-locked");
        el.title = `${featureName}为 VIP 专属，开通后可用`;
      });
    settingEl.title = `${featureName}为 VIP 专属，开通后可用`;
    settingEl.addEventListener(
      "click",
      (event) => {
        if (isVipActive()) return;
        event.preventDefault();
        event.stopPropagation();
        showActivationDialog();
      },
      true
    );
  }

  const loadFilterPreferences = () => {
    try {
      const parsed = JSON.parse(localStorage.getItem(FILTER_STORAGE_KEY) || "{}");
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? parsed
        : {};
    } catch (e) {
      return {};
    }
  };

  const saveFilterPreferences = () => {
    try {
      localStorage.setItem(
        FILTER_STORAGE_KEY,
        JSON.stringify({
          include: elements.includeInput?.value || "",
          exclude: elements.excludeInput?.value || "",
          detailExclude: elements.detailExcludeInput?.value || "",
          companyInclude: elements.companyIncludeInput?.value || "",
          companyExclude: elements.companyExcludeInput?.value || "",
          tagInclude: elements.tagIncludeInput?.value || "",
          tagExclude: elements.tagExcludeInput?.value || "",
          location: elements.locationInput?.value || "",
          locationOrder: elements.locationOrderInput
            ? !!elements.locationOrderInput.checked
            : true,
          resume: elements.resumeEnabledInput
            ? !!elements.resumeEnabledInput.checked
            : state.resumeEnabled !== false,
          onlineFirst: elements.onlineFirstInput
            ? !!elements.onlineFirstInput.checked
            : state.onlineFirst !== false,
          matchSort: elements.matchSortInput
            ? !!elements.matchSortInput.checked
            : state.matchSortEnabled !== false,
          salaryMin: elements.salaryMinInput?.value || "",
          salaryMax: elements.salaryMaxInput?.value || "",
        })
      );
    } catch (e) {
      // 忽略存储异常
    }
  };

  function updateDashboard() {
    if (!elements.statValues) return;
    Object.keys(state.stats).forEach((key) => {
      const valueElement = elements.statValues[key];
      if (valueElement) {
        valueElement.textContent = String(state.stats[key]);
      }
    });
  }

  function resetRunStats() {
    state.stats = {
      scanned: 0,
      matched: 0,
      success: 0,
      skipped: 0,
      failed: 0,
    };
    updateDashboard();
  }

  function getDailyApplyCount() {
    const today = getToday();
    const storedDate = localStorage.getItem(DAILY_APPLY_DATE_KEY);
    if (storedDate !== today) {
      localStorage.setItem(DAILY_APPLY_DATE_KEY, today);
      localStorage.setItem(DAILY_APPLY_COUNT_KEY, "0");
      return 0;
    }
    const count = parseInt(
      localStorage.getItem(DAILY_APPLY_COUNT_KEY) || "0",
      10
    );
    return Number.isFinite(count) && count > 0 ? count : 0;
  }

  function incrementDailyApplyCount() {
    const count = getDailyApplyCount() + 1;
    localStorage.setItem(DAILY_APPLY_DATE_KEY, getToday());
    localStorage.setItem(DAILY_APPLY_COUNT_KEY, String(count));
    return count;
  }

  function getDailyApplyLimit() {
    const limit = Number(settings.dailyApplyLimit);
    return Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 0;
  }

  function isDailyApplyLimitReached() {
    const limit = getDailyApplyLimit();
    return limit > 0 && getDailyApplyCount() >= limit;
  }

  function updateDailyApplyDisplay() {
    if (!elements.dailyApplyText) return;
    const limit = getDailyApplyLimit();
    const count = getDailyApplyCount();
    elements.dailyApplyText.textContent =
      limit > 0 ? `今日投递：${count} / ${limit}` : `今日投递：${count} / 不限`;
    elements.dailyApplyText.classList.toggle(
      "is-limit",
      limit > 0 && count >= limit
    );
  }

  function updateApiCacheDisplay() {
    if (!elements.apiCacheText) return;
    let size = 0;
    try {
      size = APIInterceptor.getCacheSize();
    } catch (e) {
      size = 0;
    }
    elements.apiCacheText.textContent = `接口缓存：${size} 个岗位（用于提前筛选 HR 状态/薪资）`;
  }

  function isChatRunContext() {
    try {
      return (
        typeof UI !== "undefined" &&
        UI.currentPageType === UI.PAGE_TYPES.CHAT
      );
    } catch (e) {
      return false;
    }
  }

  function formatRemainDuration(ms) {
    const totalSeconds = Math.max(0, Math.ceil((Number(ms) || 0) / 1000));
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(
      2,
      "0"
    )}`;
  }

  function updateRunControlButton() {
    const btn = elements.controlBtn;
    if (!btn) return;
    const chat = isChatRunContext();
    if (state.isRunning) {
      btn.textContent = chat ? "停止智能聊天" : "停止海投";
      btn.classList.add("is-running");
      return;
    }
    btn.classList.remove("is-running");
    const pause = state.riskPause;
    if (chat) {
      if (pause && pause.requiresManual) {
        btn.textContent = "验证后继续聊天";
      } else if (pause && pause.level === "cooldown") {
        btn.textContent = "冷却中 · 点击继续";
      } else {
        btn.textContent = "开始智能聊天";
      }
      return;
    }
    if (pause && pause.level === "daily_limit") {
      btn.textContent = "今日已达上限";
    } else if (pause && pause.requiresManual) {
      btn.textContent = "验证后继续海投";
    } else if (pause && pause.level === "cooldown") {
      btn.textContent = "冷却中 · 点击继续";
    } else if (!isVipActive()) {
      btn.textContent = "启动海投";
    } else if (TaskQueue.getWaitingCity()) {
      btn.textContent = `继续海投 · ${TaskQueue.getWaitingCity()}`;
    } else if (TaskQueue.canResume()) {
      btn.textContent = "继续海投";
    } else {
      btn.textContent = "启动海投";
    }
  }

  function renderQueuePanel() {
    if (!elements.queuePanel) return;
    if (!isVipActive()) {
      if (elements.queueSummary) {
        elements.queueSummary.textContent = "VIP 专属";
        elements.queueSummary.className = "bhp-queue-summary is-idle";
      }
      if (elements.queueResetBtn) elements.queueResetBtn.disabled = true;
      if (elements.queueList) {
        elements.queueList.innerHTML = "";
        const locked = document.createElement("div");
        locked.className = "bhp-queue-empty";
        locked.textContent =
          "跨城市任务队列与断点续投为 VIP 专属功能，开通后按地区顺序逐城市投递并自动保存断点。";
        elements.queueList.appendChild(locked);
      }
      return;
    }
    const tasks = TaskQueue.getTasks();
    const savedSummary = TaskQueue.getSummary();
    const waitingCity = TaskQueue.getWaitingCity();
    const completed = TaskQueue.isCompleted();
    let summaryText = "待开始";
    let summaryState = "idle";
    if (completed) {
      summaryText = `已完成 ${savedSummary.doneTasks}/${savedSummary.totalTasks} 个任务`;
      summaryState = "done";
    } else if (waitingCity) {
      summaryText = `等待切换到「${waitingCity}」`;
      summaryState = "waiting";
    } else if (savedSummary.activeTask) {
      summaryText = `当前「${savedSummary.activeTask.name}」· ${savedSummary.doneTasks}/${savedSummary.totalTasks} 已完成`;
      summaryState = "active";
    }
    if (elements.queueSummary) {
      elements.queueSummary.textContent = summaryText;
      elements.queueSummary.className = `bhp-queue-summary is-${summaryState}`;
    }
    if (elements.queueResetBtn) {
      elements.queueResetBtn.disabled = !!state.isRunning;
      elements.queueResetBtn.title = state.isRunning
        ? "请先停止海投再重置队列"
        : "清空任务队列与断点进度";
    }
    const list = elements.queueList;
    if (!list) return;
    list.innerHTML = "";
    if (!tasks.length) {
      const empty = document.createElement("div");
      empty.className = "bhp-queue-empty";
      empty.textContent =
        "点击「启动海投」后自动生成任务；按地区顺序逐个城市投递并保存断点。";
      list.appendChild(empty);
      return;
    }
    tasks.forEach((task) => {
      const chip = document.createElement("div");
      const isCurrent =
        !completed && savedSummary.activeTask && savedSummary.activeTask.id === task.id;
      chip.className = `bhp-queue-chip is-${task.status}${
        isCurrent ? " is-current" : ""
      }${waitingCity && task.city === waitingCity && isCurrent ? " is-waiting" : ""}`;
      const dot = document.createElement("span");
      dot.className = "bhp-queue-chip-dot";
      const name = document.createElement("span");
      name.className = "bhp-queue-chip-name";
      name.textContent = task.name;
      const meta = document.createElement("span");
      meta.className = "bhp-queue-chip-meta";
      const counts = task.counts || {};
      if (isCurrent && waitingCity) {
        meta.textContent = "待切换城市";
      } else if (task.status === "done") {
        meta.textContent = `完成 · 成功 ${counts.success || 0}`;
      } else if (isCurrent) {
        meta.textContent = `成功 ${counts.success || 0} · 跳过 ${
          counts.skipped || 0
        }`;
      } else {
        meta.textContent = "排队中";
      }
      chip.append(dot, name, meta);
      list.appendChild(chip);
    });
  }

  function getRunStatusInfo() {
    const chat = isChatRunContext();
    const pause = state.riskPause;
    const summary = isVipActive()
      ? TaskQueue.getSummary()
      : {
          ...TaskQueue.emptyStats(),
          totalTasks: 0,
          doneTasks: 0,
          activeTask: null,
          isMultiCity: false,
          completed: false,
        };
    const activeTask = isVipActive() ? TaskQueue.getActiveTask() : null;
    const waitingCity =
      isVipActive() && !chat ? TaskQueue.getWaitingCity() : "";
    const takeoverCount = TakeoverManager.count();
    let status = "idle";
    let main = "未运行";
    let detail = "配置筛选条件后点击启动";
    let badge = "就绪";

    const dailyScheduleWait = !chat
      ? getDailyScheduleWait()
      : { waiting: false, reason: "", nextAt: 0, startMinutes: null };
    const waitingSchedule = !chat && dailyScheduleWait.waiting;

    if (state.isRunning) {
      status = "running";
      if (waitingSchedule) {
        status = "waiting";
        if (dailyScheduleWait.reason === "weekday") {
          main = "非投递工作日 · 等待中";
          detail = `仅投递 ${describeDeliveryWeekdays(
            settings.deliveryWeekdays
          )}，将在 ${formatScheduledStartAt(dailyScheduleWait.nextAt)} 自动继续`;
          badge = "投递工作日";
        } else {
          main = "定时等待中";
          detail = `每天 ${formatDailyStartTime(
            dailyScheduleWait.startMinutes
          )} 开始投递，将在 ${formatScheduledStartAt(dailyScheduleWait.nextAt)} 自动开始`;
          badge = "定时投递";
        }
      } else if (chat) {
        main = "智能聊天运行中";
        const info =
          typeof Core !== "undefined" && Core.getCurrentChatInfo
            ? Core.getCurrentChatInfo()
            : {};
        detail = `当前会话：${info.hrName || "识别中"}${
          info.company ? ` · ${info.company}` : ""
        } · ${isVipActive() && settings.autoReply ? "AI 自动回复" : "基础流程"}`;
      } else {
        main = "海投运行中";
        const total = Array.isArray(state.jobList) ? state.jobList.length : 0;
        const currentCard =
          total > 0
            ? state.jobList[Math.min(state.currentIndex, total - 1)]
            : null;
        const currentTitle = currentCard
          ? (
              currentCard.querySelector?.(
                ".job-name, .job-card__name, .job-card__title-main"
              )?.textContent || ""
            )
              .replace(/\s+/g, " ")
              .trim()
              .slice(0, 18)
          : "";
        const parts = [];
        if (activeTask) parts.push(`任务「${activeTask.name}」`);
        if (total > 0) {
          parts.push(
            `进度 ${Math.min(state.currentIndex + 1, total)}/${total}`
          );
        } else {
          parts.push("正在筛选当前页面岗位");
        }
        if (currentTitle) parts.push(currentTitle);
        detail = parts.join(" · ");
      }
      if (!waitingSchedule) badge = "运行中";
    } else if (pause) {
      if (pause.level === "daily_limit") {
        status = "error";
        main = "已停止 · 达到每日上限";
        detail = pause.reason || "请明天再试，断点进度已保存";
        badge = "每日上限";
      } else if (pause.requiresManual) {
        status = "paused";
        main =
          pause.level === "captcha"
            ? "已暂停 · 等待完成验证码/安全验证"
            : "已暂停 · 账号安全风控";
        detail = `${
          pause.reason ? `提示：${pause.reason} · ` : ""
        }请人工处理后在页面完成验证，再点击继续`;
        badge = pause.label || "需人工处理";
      } else if (pause.level === "cooldown") {
        const remaining = Math.max(0, (pause.resumeAt || 0) - Date.now());
        status = "cooldown";
        main = "已暂停 · 临时操作频繁冷却中";
        detail =
          remaining > 0
            ? `约 ${formatRemainDuration(
                remaining
              )} 后自动继续，也可手动点击继续`
            : "冷却即将结束，准备自动继续";
        badge = "临时冷却";
      }
    } else if (!chat && waitingCity) {
      status = "waiting";
      main = `等待切换到「${waitingCity}」`;
      detail = "请将页面城市切换为该城市后点击「继续海投」，断点进度已保存";
      badge = "等待切换城市";
    } else if (!chat && summary.completed) {
      status = "done";
      main = "任务队列已完成";
      detail = `成功 ${summary.success} · 跳过 ${summary.skipped} · 失败 ${summary.failed}`;
      badge = "已完成";
    } else if (!chat && TaskQueue.canResume()) {
      status = "paused";
      main = "已暂停 · 可断点续投";
      detail = `已保存进度：成功 ${summary.success}，跳过 ${summary.skipped}${
        activeTask ? ` · 当前任务「${activeTask.name}」` : ""
      }`;
      badge = "断点已保存";
    } else if (chat) {
      detail = "点击「开始智能聊天」监控 HR 消息";
    }

    if (takeoverCount > 0) {
      detail += `${detail ? " · " : ""}人工接管 ${takeoverCount} 个会话`;
    }
    return { status, main, detail, badge };
  }

  function updateRunStatus() {
    const info = getRunStatusInfo();
    if (elements.runStatusBar) {
      elements.runStatusBar.className = `bhp-run-status is-${info.status}`;
      elements.runStatusBar.dataset.status = info.status;
    }
    if (elements.runStatusText) elements.runStatusText.textContent = info.main;
    if (elements.runStatusDetail) {
      elements.runStatusDetail.textContent = info.detail;
    }
    if (elements.runStatusBadge) {
      elements.runStatusBadge.textContent = info.badge;
    }
    if (elements.logConsoleState) {
      const dotState = state.isRunning
        ? info.status === "waiting"
          ? "定时等待"
          : "运行中"
        : state.riskPause
        ? "已暂停"
        : TaskQueue.getWaitingCity()
        ? "等待切换"
        : "本地运行";
      elements.logConsoleState.innerHTML = `<i></i>${dotState}`;
    }
    updateTakeoverUI();
  }

  function updateTakeoverUI() {
    const statusEl = elements.takeoverStatusText;
    const btn = elements.takeoverBtn;
    if (!statusEl && !btn) return;
    let hrKey = "";
    let displayName = "";
    try {
      const info =
        typeof Core !== "undefined" && Core.getCurrentChatInfo
          ? Core.getCurrentChatInfo()
          : {};
      hrKey = String(
        info.hrKey || Core.currentMonitoredHR || ""
      ).toLowerCase();
      displayName = [info.hrName, info.company].filter(Boolean).join(" · ");
    } catch (e) {
      hrKey = "";
    }
    const record = hrKey ? TakeoverManager.get(hrKey) : null;
    const isTaken = !!record;
    if (statusEl) {
      if (!hrKey) {
        statusEl.textContent = "人工接管：打开会话后可接管当前 HR";
        statusEl.className = "bhp-takeover-status";
      } else if (isTaken) {
        const alertText = record.lastAlert
          ? ` · 最近提醒：${record.lastAlert.label}「${String(
              record.lastAlert.message || ""
            ).slice(0, 22)}」`
          : "";
        statusEl.textContent = `人工接管中 · 已暂停自动回复${
          record.reason ? `（${record.reason}）` : ""
        }${alertText}`;
        statusEl.className = "bhp-takeover-status is-taken";
        statusEl.title = record.lastAlert?.message || record.message || "";
      } else {
        statusEl.textContent = `自动回复中${
          displayName ? ` · ${displayName}` : ""
        } · 关键消息会提醒并转人工接管`;
        statusEl.className = "bhp-takeover-status";
        statusEl.title = "";
      }
    }
    if (btn) {
      btn.textContent = !hrKey
        ? "接管当前会话"
        : isTaken
        ? "恢复 AI 自动回复"
        : "人工接管当前会话";
      btn.classList.toggle("is-taken", isTaken);
      btn.title = !hrKey
        ? "请先打开一个 HR 会话"
        : isTaken
        ? "解除当前会话的人工接管，恢复自动回复"
        : "暂停当前会话的自动回复，由你人工跟进";
    }
  }

  function toggleCurrentChatTakeover() {
    if (typeof Core === "undefined") return false;
    const info = Core.getCurrentChatInfo ? Core.getCurrentChatInfo() : {};
    const hrKey = String(
      info.hrKey || Core.currentMonitoredHR || ""
    ).toLowerCase();
    if (!hrKey) {
      if (typeof showNotification === "function") {
        showNotification("未识别到当前会话，请先打开一个 HR 对话", "error");
      }
      return false;
    }
    const label = [info.hrName, info.company].filter(Boolean).join(" · ");
    if (TakeoverManager.isTakenOver(hrKey)) {
      TakeoverManager.release(hrKey);
      Core.log(`已解除人工接管并恢复自动回复：${label || hrKey}`);
      if (typeof showNotification === "function") {
        showNotification("已恢复 AI 自动回复");
      }
    } else {
      TakeoverManager.setTakeover(hrKey, {
        hrName: info.hrName || "",
        company: info.company || "",
        jobTitle: Core.getPositionName ? Core.getPositionName() : "",
        reason: "人工接管",
        source: "manual",
      });
      Core.log(`已人工接管当前会话：${label || hrKey}，已暂停自动回复`);
      if (typeof showNotification === "function") {
        showNotification("已人工接管，暂停自动回复");
      }
    }
    updateTakeoverUI();
    updateRunStatus();
    return true;
  }

  function pauseRunForWaitingCity(city) {
    state.isRunning = false;
    state.currentIndex = 0;
    if (TaskQueue.isManaged()) TaskQueue.syncStats();
    if (elements.logSearchInput) elements.logSearchInput.value = "";
    updateRunControlButton();
    updateDailyApplyDisplay();
    updateRunStatus();
    renderQueuePanel();
    NotifyCenter.notify(
      `${RiskControl.platformLabel()} 等待切换城市`,
      `请将页面城市切换为「${city}」后点击「继续海投」，断点进度已保存`,
      { level: "high", type: "info", tag: "queue-wait-city", sound: true }
    );
  }

  function stopRunForRiskPause(level = "") {
    const chat = isChatRunContext();
    const pause = state.riskPause;
    if (pause && !pause.page) pause.page = chat ? "chat" : "jobs";
    state.isRunning = false;
    state.currentIndex = 0;
    if (!chat && TaskQueue.isManaged()) {
      TaskQueue.syncStats();
    }
    if (chat && typeof Core !== "undefined" && Core.messageObserver) {
      Core.messageObserver.disconnect();
      Core.messageObserver = null;
    }
    updateRunControlButton();
    updateDailyApplyDisplay();
    updateRunStatus();
    renderQueuePanel();
  }

  function resumeRunFromRiskPause(token) {
    const pause = state.riskPause;
    if (!pause || pause.token !== token || pause.requiresManual || state.isRunning) {
      return false;
    }
    const chat =
      pause.page === "chat" || (isChatRunContext() && !TaskQueue.canResume());
    if (!chat && !TaskQueue.canResume()) {
      Core.log("冷却结束，但任务队列已完成或已重置，请手动重新启动");
      RiskControl.clearPause();
      updateRunControlButton();
      updateRunStatus();
      return false;
    }
    const challenge = RiskControl.detectChallenge();
    if (challenge) {
      RiskControl.clearPause();
      state.riskPause = {
        level: "captcha",
        label: "安全验证/验证码",
        reason: RiskControl.shortText(challenge.text || "请完成安全验证"),
        requiresManual: true,
        resumeAt: 0,
        startedAt: Date.now(),
        token: ++RiskControl.tokenSeq,
        source: "cooldown-end",
        page: chat ? "chat" : "jobs",
      };
      Core.log(
        "冷却结束时检测到安全验证/验证码，已暂停并等待人工完成验证后点击继续"
      );
      NotifyCenter.notify(
        `${RiskControl.platformLabel()} 安全验证/验证码`,
        "冷却结束时检测到安全验证，请人工完成验证后点击继续",
        { level: "critical", type: "error", tag: "risk-captcha", sound: true }
      );
      updateRunControlButton();
      updateRunStatus();
      return false;
    }
    RiskControl.clearPause();
    Core.log("风控冷却结束，自动恢复运行");
    if (chat) {
      toggleChatProcess();
    } else {
      toggleProcess();
    }
    return true;
  }

  class ErrorHandler {
    static handle(error, context = '') {
      const errorInfo = {
        message: error.message,
        stack: error.stack,
        context,
        timestamp: new Date().toISOString()
      };

      console.error(`[${context}]`, error);

      if (state.settings && state.settings.errorReporting) {
        this.report(errorInfo);
      }

      return errorInfo;
    }

    static async wrap(fn, context) {
      try {
        return await fn();
      } catch (error) {
        return this.handle(error, context);
      }
    }

    static report(errorInfo) {
      console.log('Error reported:', errorInfo);
    }
  }

  class APIInterceptor {
    static _initialized = false;
    static jobListCache = new Map();
    static jobSecurityIndex = new Map();
    static jobTitleIndex = new Map();
    static CACHE_MAX_AGE = 10 * 60 * 1000;
    static CACHE_LIMIT = 1500;

    static init() {
      if (this._initialized) return;
      this._initialized = true;

      const originalOpen = XMLHttpRequest.prototype.open;
      const originalSend = XMLHttpRequest.prototype.send;

      XMLHttpRequest.prototype.open = function (method, url, ...args) {
        this._url = String(url || '');
        this._method = method;
        return originalOpen.apply(this, [method, url, ...args]);
      };

      XMLHttpRequest.prototype.send = function (...args) {
        const requestUrl = this._url || '';

        if (APIInterceptor.isJobDetailUrl(requestUrl)) {
          APIInterceptor.captureSecurityId(requestUrl);
        }

        if (
          APIInterceptor.isJobListUrl(requestUrl) ||
          APIInterceptor.isJobDetailUrl(requestUrl)
        ) {
          this.addEventListener('loadend', function () {
            try {
              const payload =
                this.response && typeof this.response === 'object'
                  ? this.response
                  : JSON.parse(this.responseText || '{}');
              const finalUrl = this.responseURL || requestUrl;
              if (APIInterceptor.isJobListUrl(finalUrl)) {
                APIInterceptor.cacheJobList(payload);
              } else if (APIInterceptor.isJobDetailUrl(finalUrl)) {
                APIInterceptor.captureSecurityId(finalUrl);
                APIInterceptor.cacheJobDetail(payload, finalUrl);
              }
            } catch (e) {
              // 忽略非 JSON 响应
            }
          }, { once: true });
        }

        return originalSend.apply(this, args);
      };

      const originalFetch = window.fetch;
      if (typeof originalFetch === 'function') {
        window.fetch = async function (...args) {
          const input = args[0];
          const requestUrl =
            typeof input === 'string'
              ? input
              : input?.url || input?.href || '';

          if (APIInterceptor.isJobDetailUrl(requestUrl)) {
            APIInterceptor.captureSecurityId(requestUrl);
          }

          const response = await originalFetch.apply(this, args);
          const finalUrl = response?.url || requestUrl;

          try {
            if (APIInterceptor.isJobListUrl(finalUrl)) {
              response
                .clone()
                .json()
                .then((payload) => APIInterceptor.cacheJobList(payload))
                .catch(() => {});
            } else if (APIInterceptor.isJobDetailUrl(finalUrl)) {
              APIInterceptor.captureSecurityId(finalUrl);
              response
                .clone()
                .json()
                .then((payload) =>
                  APIInterceptor.cacheJobDetail(payload, finalUrl)
                )
                .catch(() => {});
            }
          } catch (e) {
            // 不影响页面自身的 fetch 请求
          }

          return response;
        };
      }

      console.log('[API拦截器] 已启动（支持岗位列表接口缓存）');
    }

    static isJobListUrl(url) {
      return /\/wapi\/zpgeek\/(?:search\/joblist|pc\/recommend\/job\/list|pc\/special\/zone\/joblist)\.json/i.test(
        String(url || '')
      );
    }

    static isJobDetailUrl(url) {
      return /\/wapi\/zpgeek\/job\/detail\.json/i.test(String(url || ''));
    }

    static captureSecurityId(url) {
      try {
        const urlObj = new URL(String(url || ''), window.location.origin);
        const securityId = urlObj.searchParams.get('securityId');
        const lid = urlObj.searchParams.get('lid');

        if (securityId) {
          state.securityIdCache.set('current', {
            securityId,
            lid,
            jobId: null,
            timestamp: Date.now(),
          });
          console.log(
            `[API拦截器] 捕获securityId: ${securityId.substring(0, 20)}...`
          );
        }
      } catch (e) {
        // 忽略 URL 解析异常
      }
    }

    static firstDefined(...values) {
      return values.find(
        (value) => value !== undefined && value !== null && value !== ''
      );
    }

    static normalizeJobMeta(raw, timestamp = Date.now()) {
      if (!raw || typeof raw !== 'object') return null;

      const jobInfo = raw.jobInfo || {};
      const bossInfo = raw.bossInfo || {};
      const brandInfo = raw.brandComInfo || {};

      const jobId = String(
        this.firstDefined(
          raw.encryptJobId,
          raw.encryptId,
          raw.jobId,
          jobInfo.encryptId,
          ''
        ) || ''
      );
      const securityId = String(
        this.firstDefined(raw.securityId, jobInfo.securityId, '') || ''
      );
      if (!jobId && !securityId) return null;

      const salary = String(
        this.firstDefined(
          raw.salaryDesc,
          raw.jobSalary,
          jobInfo.salaryDesc,
          ''
        ) || ''
      ).trim();
      const bossOnlineRaw = this.firstDefined(
        raw.bossOnline,
        bossInfo.bossOnline,
        false
      );
      const bossOnline =
        bossOnlineRaw === true ||
        bossOnlineRaw === 1 ||
        bossOnlineRaw === '1';
      const activeDesc = String(
        this.firstDefined(
          raw.activeTimeDesc,
          raw.hrActiveTimeDesc,
          raw.bossActiveTimeDesc,
          bossInfo.activeTimeDesc,
          ''
        ) || ''
      ).trim();

      const cityName = String(
        this.firstDefined(
          raw.cityName,
          raw.city,
          raw.workCity,
          raw.jobCity,
          raw.cityNameStr,
          raw.locationCity,
          raw.workCityName,
          jobInfo.cityName,
          jobInfo.city,
          jobInfo.workCity,
          jobInfo.jobCity,
          jobInfo.cityNameStr,
          jobInfo.locationCity,
          ''
        ) || ''
      ).trim();
      const areaDistrict = String(
        this.firstDefined(
          raw.areaDistrict,
          raw.districtName,
          raw.district,
          raw.areaName,
          raw.cityDistrict,
          raw.workArea,
          jobInfo.areaDistrict,
          jobInfo.districtName,
          jobInfo.district,
          jobInfo.areaName,
          jobInfo.cityDistrict,
          jobInfo.workArea,
          ''
        ) || ''
      ).trim();
      const businessDistrict = String(
        this.firstDefined(
          raw.businessDistrict,
          raw.businessDistrictName,
          raw.businessArea,
          jobInfo.businessDistrict,
          jobInfo.businessDistrictName,
          jobInfo.businessArea,
          ''
        ) || ''
      ).trim();
      const explicitLocation = String(
        this.firstDefined(
          raw.locationText,
          raw.locationName,
          raw.workAddress,
          raw.address,
          raw.jobAddress,
          raw.workLocation,
          jobInfo.locationText,
          jobInfo.locationName,
          jobInfo.workAddress,
          jobInfo.address,
          jobInfo.jobAddress,
          jobInfo.workLocation,
          ''
        ) || ''
      ).trim();
      const jobName = String(
        this.firstDefined(raw.jobName, jobInfo.jobName, '') || ''
      ).trim();
      const brandName = String(
        this.firstDefined(
          raw.brandName,
          brandInfo.brandName,
          bossInfo.brandName,
          ''
        ) || ''
      ).trim();
      const bossName = String(
        this.firstDefined(raw.bossName, raw.hrName, bossInfo.name, '') || ''
      ).trim();
      const goldHunterRaw = this.firstDefined(
        raw.goldHunter,
        bossInfo.goldHunter,
        false
      );
      const jobLabelsSource =
        [
          raw.jobLabels,
          raw.labels,
          raw.jobLabelList,
          jobInfo.jobLabels,
          jobInfo.labels,
        ].find((value) => Array.isArray(value)) || [];
      const jobLabels = jobLabelsSource
        .map((label) => String(label || '').trim())
        .filter(Boolean)
        .slice(0, 12);
      const experienceText = String(
        this.firstDefined(
          raw.experienceDesc,
          raw.workExp,
          raw.workExperience,
          jobInfo.experienceDesc,
          jobInfo.workExp,
          jobInfo.workExperience,
          jobInfo.experience,
          ''
        ) || ''
      ).trim();
      const educationText = String(
        this.firstDefined(
          raw.degreeDesc,
          raw.eduLevel,
          raw.education,
          raw.degreeCategory,
          jobInfo.degreeDesc,
          jobInfo.eduLevel,
          jobInfo.education,
          jobInfo.degreeCategory,
          jobInfo.degree,
          ''
        ) || ''
      ).trim();

      return {
        jobId,
        securityId,
        lid: String(this.firstDefined(raw.lid, '') || ''),
        jobName,
        brandName,
        bossName,
        salary,
        cityName,
        areaDistrict,
        businessDistrict,
        locationText: composeLocation({
          explicit: explicitLocation,
          city: cityName,
          area: areaDistrict,
          business: businessDistrict,
        }),
        activeText: bossOnline ? '在线' : activeDesc,
        bossOnline,
        goldHunter:
          goldHunterRaw === true ||
          goldHunterRaw === 1 ||
          goldHunterRaw === '1',
        jobLabels,
        experienceText,
        educationText,
        timestamp,
        source: 'api',
      };
    }

    static mergeJobMeta(existing, meta) {
      const merged = { ...(existing || {}), ...meta };
      const textFields = [
        "jobId",
        "securityId",
        "lid",
        "jobName",
        "brandName",
        "bossName",
        "salary",
        "cityName",
        "areaDistrict",
        "businessDistrict",
        "locationText",
        "activeText",
        "experienceText",
        "educationText",
      ];
      textFields.forEach((field) => {
        if (!merged[field] && existing?.[field]) {
          merged[field] = existing[field];
        }
      });
      if (
        (!Array.isArray(merged.jobLabels) || merged.jobLabels.length === 0) &&
        Array.isArray(existing?.jobLabels) &&
        existing.jobLabels.length > 0
      ) {
        merged.jobLabels = existing.jobLabels;
      }
      return merged;
    }

    static cacheJobList(payload) {
      const list = payload?.zpData?.jobList || payload?.zpData?.list;
      if (!Array.isArray(list) || list.length === 0) return 0;

      let added = 0;
      for (const raw of list) {
        const meta = this.normalizeJobMeta(raw);
        if (!meta) continue;

        const key = meta.jobId || meta.securityId;
        this.jobListCache.set(
          key,
          this.mergeJobMeta(this.jobListCache.get(key), meta)
        );
        if (meta.securityId) {
          this.jobSecurityIndex.set(meta.securityId, key);
        }
        const titleKey = this.titleKey(meta.jobName, meta.brandName);
        if (titleKey) {
          this.jobTitleIndex.set(titleKey, key);
        }
        added++;
      }

      this.trimCache();
      if (added) {
        try {
          updateApiCacheDisplay();
        } catch (e) {
          // UI 可能尚未创建
        }
      }
      return added;
    }

    static cacheJobDetail(payload, url) {
      const zpData = payload?.zpData;
      if (!zpData) return null;

      let securityId = '';
      try {
        securityId =
          new URL(String(url || ''), location.origin).searchParams.get(
            'securityId'
          ) || '';
      } catch (e) {
        securityId = '';
      }

      const meta = this.normalizeJobMeta({
        ...zpData,
        securityId: this.firstDefined(zpData.securityId, securityId),
      });
      if (!meta) return null;

      const key = meta.jobId || meta.securityId;
      this.jobListCache.set(
        key,
        this.mergeJobMeta(this.jobListCache.get(key), meta)
      );
      if (meta.securityId) {
        this.jobSecurityIndex.set(meta.securityId, key);
      }
      const titleKey = this.titleKey(meta.jobName, meta.brandName);
      if (titleKey) {
        this.jobTitleIndex.set(titleKey, key);
      }
      this.trimCache();
      try {
        updateApiCacheDisplay();
      } catch (e) {
        // UI 可能尚未创建
      }
      return meta;
    }

    static titleKey(title, company) {
      const normalize = (value) =>
        String(value || '')
          .toLowerCase()
          .replace(/\s+/g, '')
          .replace(/[·\-—_]/g, '');
      const normalizedTitle = normalize(title);
      if (!normalizedTitle) return '';
      return `${normalizedTitle}|${normalize(company)}`;
    }

    static trimCache() {
      while (this.jobListCache.size > this.CACHE_LIMIT) {
        const oldestKey = this.jobListCache.keys().next().value;
        const oldMeta = this.jobListCache.get(oldestKey);
        this.jobListCache.delete(oldestKey);
        if (
          oldMeta?.securityId &&
          this.jobSecurityIndex.get(oldMeta.securityId) === oldestKey
        ) {
          this.jobSecurityIndex.delete(oldMeta.securityId);
        }
      }
    }

    static getJobInfo({ jobId, securityId, title, company } = {}) {
      let key = null;

      if (securityId && this.jobSecurityIndex.has(securityId)) {
        key = this.jobSecurityIndex.get(securityId);
      }
      if (!key && jobId && this.jobListCache.has(jobId)) {
        key = jobId;
      }
      if (!key) {
        const titleKey = this.titleKey(title, company);
        if (titleKey && this.jobTitleIndex.has(titleKey)) {
          key = this.jobTitleIndex.get(titleKey);
        }
      }

      const meta = key ? this.jobListCache.get(key) : null;
      if (!meta) return null;
      if (Date.now() - (meta.timestamp || 0) > this.CACHE_MAX_AGE) {
        return null;
      }
      return meta;
    }

    static getCacheSize() {
      return this.jobListCache.size;
    }

    static getCurrentSecurityId() {
      const cached = state.securityIdCache.get('current');
      if (cached && Date.now() - cached.timestamp < 300000) {
        return cached;
      }
      return null;
    }
  }

  // 尽早挂载网络拦截器，尽量捕获首屏岗位列表接口数据
  APIInterceptor.init();

  class DOMCache {
    static cache = new Map();
    static maxAge = CONFIG.PERFORMANCE.DOM_CACHE_MAX_AGE;

    static get(selector) {
      const cached = this.cache.get(selector);
      if (cached && Date.now() - cached.time < this.maxAge) {
        return cached.element;
      }

      const element = document.querySelector(selector);
      if (element) {
        this.cache.set(selector, { element, time: Date.now() });
      }
      return element;
    }

    static getAll(selector) {
      return document.querySelectorAll(selector);
    }

    static clear() {
      this.cache.clear();
    }

    static remove(selector) {
      this.cache.delete(selector);
    }
  }

  class ManagedSet {
    constructor(maxSize = 500) {
      this.items = new Set();
      this.maxSize = maxSize;
    }

    add(item) {
      if (this.items.size >= this.maxSize) {
        const firstItem = this.items.values().next().value;
        this.items.delete(firstItem);
      }
      this.items.add(item);
    }

    has(item) {
      return this.items.has(item);
    }

    delete(item) {
      return this.items.delete(item);
    }

    clear() {
      this.items.clear();
    }

    get size() {
      return this.items.size;
    }

    toArray() {
      return Array.from(this.items);
    }
  }

  class EventManager {
    static listeners = new Map();

    static add(element, event, handler, options = {}) {
      const key = `${element.id || element.className || element.tagName}-${event}-${Date.now()}`;

      if (this.listeners.has(key)) {
        this.remove(key);
      }

      element.addEventListener(event, handler, options);
      this.listeners.set(key, { element, event, handler });
      return key;
    }

    static remove(key) {
      const listener = this.listeners.get(key);
      if (listener) {
        listener.element.removeEventListener(
          listener.event,
          listener.handler
        );
        this.listeners.delete(key);
      }
    }

    static removeAll() {
      this.listeners.forEach((_, key) => this.remove(key));
    }

    static getByElement(element) {
      const results = [];
      this.listeners.forEach((listener, key) => {
        if (listener.element === element) {
          results.push({ key, ...listener });
        }
      });
      return results;
    }
  }

  class DOMUtils {
    static async waitForAndAct(selector, action, options = {}) {
      const {
        timeout = 5000,
        retryInterval = 100,
        maxRetries = 3
      } = options;

      for (let i = 0; i < maxRetries; i++) {
        try {
          const element = await Core.waitForElement(selector, timeout);
          if (element) {
            const result = await action(element);
            return result;
          }
        } catch (error) {
          if (i === maxRetries - 1) throw error;
          await Core.delay(retryInterval);
        }
      }
      return null;
    }

    static async clickElement(selector, options = {}) {
      return this.waitForAndAct(selector, async (element) => {
        await Core.simulateClick(element);
        return true;
      }, options);
    }

    static async inputText(selector, text, options = {}) {
      return this.waitForAndAct(selector, async (element) => {
        element.textContent = "";
        element.focus();
        document.execCommand("insertText", false, text);
        return true;
      }, options);
    }

    static debounce(fn, delay = CONFIG.UI.DEBOUNCE_DELAY) {
      let timer = null;
      return function (...args) {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => fn.apply(this, args), delay);
      };
    }

    static throttle(fn, delay = CONFIG.UI.DEBOUNCE_DELAY) {
      let lastTime = 0;
      return function (...args) {
        const now = Date.now();
        if (now - lastTime >= delay) {
          lastTime = now;
          return fn.apply(this, args);
        }
      };
    }
  }

  class StorageManager {
    static setItem(key, value) {
      try {
        localStorage.setItem(
          key,
          typeof value === "string" ? value : JSON.stringify(value)
        );
        return true;
      } catch (error) {
        Core.log(`设置存储项 ${key} 失败: ${error.message}`);
        return false;
      }
    }

    static getItem(key, defaultValue = null) {
      try {
        const value = localStorage.getItem(key);
        return value !== null ? value : defaultValue;
      } catch (error) {
        Core.log(`获取存储项 ${key} 失败: ${error.message}`);
        return defaultValue;
      }
    }

    static addRecordWithLimit(storageKey, record, currentSet, limit) {
      try {
        if (currentSet.has(record)) {
          return;
        }

        let records = this.getParsedItem(storageKey, []);
        records = Array.isArray(records) ? records : [];

        if (records.length >= limit) {
          records.shift();
        }

        records.push(record);
        currentSet.add(record);
        this.setItem(storageKey, records);

        console.log(
          `存储管理: 添加记录${records.length >= limit ? "并删除最早记录" : ""
          }，当前${storageKey}数量: ${records.length}/${limit}`
        );
      } catch (error) {
        console.log(`存储管理出错: ${error.message}`);
      }
    }

    static getParsedItem(storageKey, defaultValue = []) {
      try {
        const data = this.getItem(storageKey);
        return data ? JSON.parse(data) : defaultValue;
      } catch (error) {
        Core.log(`解析存储记录出错: ${error.message}`);
        return defaultValue;
      }
    }

    static ensureStorageLimits() {
      const limitConfigs = [
        {
          key: CONFIG.STORAGE_KEYS.PROCESSED_HRS,
          set: state.hrInteractions.processedHRs,
          limit: CONFIG.STORAGE_LIMITS.PROCESSED_HRS,
        },
        {
          key: CONFIG.STORAGE_KEYS.SENT_GREETINGS_HRS,
          set: state.hrInteractions.sentGreetingsHRs,
          limit: CONFIG.STORAGE_LIMITS.SENT_GREETINGS_HRS,
        },
        {
          key: CONFIG.STORAGE_KEYS.SENT_RESUME_HRS,
          set: state.hrInteractions.sentResumeHRs,
          limit: CONFIG.STORAGE_LIMITS.SENT_RESUME_HRS,
        },
        {
          key: CONFIG.STORAGE_KEYS.SENT_IMAGE_RESUME_HRS,
          set: state.hrInteractions.sentImageResumeHRs,
          limit: CONFIG.STORAGE_LIMITS.SENT_IMAGE_RESUME_HRS,
        },
      ];

      limitConfigs.forEach(({ key, set, limit }) => {
        const records = this.getParsedItem(key, []);
        if (records.length > limit) {
          const trimmedRecords = records.slice(-limit);
          this.setItem(key, trimmedRecords);

          set.clear();
          trimmedRecords.forEach((record) => set.add(record));

          console.log(
            `存储管理: 清理${key}记录，从${records.length}减少到${trimmedRecords.length}`
          );
        }
      });
    }
  }

  class StatePersistence {
    static saveState() {
      try {
        const stateMap = {
          aiReplyCount: state.ai.replyCount,
          lastAiDate: state.ai.lastAiDate,

          useAiReply: state.ai.useAiReply,
          processedHRs: Array.from(state.hrInteractions.processedHRs).slice(
            -CONFIG.STORAGE_LIMITS.PROCESSED_HRS
          ),
          sentGreetingsHRs: Array.from(
            state.hrInteractions.sentGreetingsHRs
          ).slice(-CONFIG.STORAGE_LIMITS.SENT_GREETINGS_HRS),
          sentResumeHRs: Array.from(state.hrInteractions.sentResumeHRs).slice(
            -CONFIG.STORAGE_LIMITS.SENT_RESUME_HRS
          ),
          sentImageResumeHRs: Array.from(
            state.hrInteractions.sentImageResumeHRs
          ).slice(-CONFIG.STORAGE_LIMITS.SENT_IMAGE_RESUME_HRS),
          useAutoSendResume: state.settings.useAutoSendResume,
          useAutoSendImageResume: state.settings.useAutoSendImageResume,
          imageResumeData: state.settings.imageResumeData,
          imageResumes: state.settings.imageResumes || [],
          greetingsList: state.settings.greetingsList || [],
          theme: state.ui.theme,
          clickDelay: state.settings.actionDelays.click,
          includeKeywords: state.includeKeywords,
          locationKeywords: state.locationKeywords,
        };

        Object.entries(stateMap).forEach(([key, value]) => {
          StorageManager.setItem(key, value);
        });
      } catch (error) {
        Core.log(`保存状态失败: ${error.message}`);
      }
    }

    static loadState() {
      try {
        state.includeKeywords = StorageManager.getParsedItem(
          "includeKeywords",
          []
        );
        state.locationKeywords =
          StorageManager.getParsedItem("locationKeywords") ||
          StorageManager.getParsedItem("excludeKeywords", []);

        const imageResumes = StorageManager.getParsedItem("imageResumes", []);
        if (Array.isArray(imageResumes))
          state.settings.imageResumes = imageResumes;

        const greetingsList = StorageManager.getParsedItem("greetingsList", []);
        if (Array.isArray(greetingsList))
          state.settings.greetingsList = greetingsList;

        StorageManager.ensureStorageLimits();
      } catch (error) {
        Core.log(`加载状态失败: ${error.message}`);
      }
    }
  }

  // ==================== 账号唯一标识（VIP 激活绑定账号） ====================
  const AccountIdentity = {
    STORAGE_KEY: "vahAccountIdentityV1",
    TTL: 30 * 60 * 1000,
    _cached: null,
    _installed: false,

    hash(input) {
      const text = String(input || "");
      let h1 = 0x811c9dc5;
      let h2 = 0x9e3779b9;
      let h3 = 0x85ebca6b;
      let h4 = 0xc2b2ae35;
      for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        h1 = Math.imul(h1 ^ code, 0x01000193);
        h2 = Math.imul(h2 ^ code, 0x27d4eb2f);
        h3 = Math.imul(h3 ^ code, 0x165667b1);
        h4 = Math.imul(h4 ^ code, 0x9e3779b1);
      }
      const hex = (n) => (n >>> 0).toString(16).padStart(8, "0");
      return hex(h1) + hex(h2) + hex(h3) + hex(h4);
    },

    normalizeValue(type, value) {
      let v = String(value == null ? "" : value).trim();
      if (!v) return "";
      try {
        if (/%[0-9A-Fa-f]{2}/.test(v)) v = decodeURIComponent(v);
      } catch (e) {
        // ignore
      }
      v = v.replace(/^["']|["']$/g, "").trim();
      if (type === "phone") {
        const digits = v.replace(/[^\d]/g, "");
        if (/^861[3-9]\d{9}$/.test(digits)) return digits.slice(2);
        if (/^1[3-9]\d{9}$/.test(digits)) return digits;
        return "";
      }
      if (/[*＊•]/.test(v)) return "";
      if (v.length < 5 || v.length > 160) return "";
      if (!/^[A-Za-z0-9_.@+\-=%/]+$/.test(v)) return "";
      return v;
    },

    maskValue(type, value) {
      const v = String(value || "");
      if (type === "phone" && v.length === 11) {
        return `${v.slice(0, 3)}****${v.slice(7)}`;
      }
      if (v.length <= 6) return v.slice(0, 2) + "***";
      return `${v.slice(0, 3)}***${v.slice(-3)}`;
    },

    buildBinding(type, value, source, score) {
      const normalized = this.normalizeValue(type, value);
      if (!normalized) return null;
      const hash = this.hash(`${ACTIVATION_PRODUCT}|${type}|${normalized}`);
      return {
        type,
        value: normalized,
        hash,
        mask: this.maskValue(type, normalized),
        source: source || "",
        score: score || 0,
        boundDeviceId: `vahd_${hash}`,
      };
    },

    consider(best, type, value, source, score) {
      const candidate = this.buildBinding(type, value, source, score);
      if (!candidate) return best;
      if (this._collector) this._collector.push(candidate);
      if (!best || candidate.score > best.score) return candidate;
      return best;
    },

    considerBest(current, candidate) {
      if (!candidate) return current;
      if (this._collector) this._collector.push(candidate);
      if (!current || candidate.score > current.score) return candidate;
      return current;
    },

    fieldKind(key) {
      const name = String(key || "");
      if (
        /^(?:phone|mobile|phoneNumber|mobilePhone|tel|telephone|cellphone|loginPhone|phoneNum|userPhone|phone_number|mobile_number)$/i.test(
          name
        )
      ) {
        return "phone";
      }
      if (
        /^(?:userId|user_id|uid|accountId|account_id|memberId|member_id|candidateId|candidate_id|geekId|geek_id|encryptUserId|encrypt_user_id|encryptUid|encrypt_uid|encryptGeekId|encrypt_geek_id|passportId|passport_id|loginId|login_id|userCode|user_code|username|userName|email|emailAddress)$/i.test(
          name
        )
      ) {
        return "id";
      }
      return "";
    },

    extractFromObject(rootValue, options = {}) {
      let best = null;
      const trustedPhone = !!options.trustedPhone;
      const baseScore = options.baseScore || 60;
      const source = options.source || "object";
      const maxDepth = options.maxDepth || 5;
      let visited = 0;
      const maxVisit = options.maxVisit || 600;
      const seen = new Set();
      const walk = (node, depth) => {
        if (!node || depth > maxDepth || visited > maxVisit) return;
        if (typeof node !== "object") return;
        if (seen.has(node)) return;
        seen.add(node);
        visited++;
        let keys = [];
        try {
          keys = Object.keys(node);
        } catch (e) {
          return;
        }
        let hasUserContext = false;
        for (const key of keys) {
          if (
            /^(?:userId|user_id|uid|geekId|geek_id|encryptUserId|encrypt_uid|encryptGeekId|username|userName|realName|email|accountId|account_id|memberId|candidateId)$/.test(
              key
            )
          ) {
            hasUserContext = true;
            break;
          }
        }
        for (const key of keys) {
          const value = node[key];
          const kind =
            this.fieldKind(key) ||
            (options.trustedId && /^id$/i.test(key) ? "id" : "");
          if (kind && (typeof value === "string" || typeof value === "number")) {
            if (kind === "phone" && !trustedPhone && !hasUserContext) continue;
            const score =
              kind === "phone"
                ? trustedPhone
                  ? 100
                  : 85
                : hasUserContext
                ? 92
                : baseScore;
            best = this.consider(
              best,
              kind,
              value,
              `${source}.${key}`,
              score
            );
          }
          if (value && typeof value === "object") walk(value, depth + 1);
        }
      };
      walk(rootValue, 0);
      return best;
    },

    readStorage() {
      let best = null;
      const stores = [];
      try {
        stores.push(["localStorage", window.localStorage]);
      } catch (e) {
        // ignore
      }
      try {
        stores.push(["sessionStorage", window.sessionStorage]);
      } catch (e) {
        // ignore
      }
      for (const [storeName, store] of stores) {
        let keys = [];
        try {
          keys = Object.keys(store);
        } catch (e) {
          continue;
        }
        for (const key of keys) {
          if (
            /^(?:vah|activation|cardKey|jobFilterPreferences|applyRecords|appliedCompanies)/i.test(
              key
            )
          ) {
            continue;
          }
          let raw = "";
          try {
            raw = store.getItem(key);
          } catch (e) {
            continue;
          }
          if (!raw || raw.length > 200000) continue;
          const userKey =
            /user|account|geek|candidate|member|profile|passport|login|personal|identity|myself|resume|info/i.test(
              key
            ) && !/job|company|hr_|recruiter|search|history/i.test(key);
          const text = String(raw).trim();
          if (text.startsWith("{") || text.startsWith("[")) {
            try {
              const obj = JSON.parse(text);
              best = this.considerBest(
                best,
                this.extractFromObject(obj, {
                  trustedPhone: userKey,
                  trustedId: userKey,
                  baseScore: userKey ? 90 : 55,
                  source: `${storeName}.${key}`,
                })
              );
            } catch (e) {
              // ignore non-JSON
            }
          } else if (userKey) {
            const kind =
              this.fieldKind(key) || (/phone|mobile|tel/i.test(key) ? "phone" : "");
            if (kind) {
              best = this.considerBest(
                best,
                this.buildBinding(
                  kind,
                  text,
                  `${storeName}.${key}`,
                  kind === "phone" ? 100 : 90
                )
              );
            }
          }
        }
      }
      return best;
    },

    readCookies() {
      let best = null;
      let cookieText = "";
      try {
        cookieText = String(document.cookie || "");
      } catch (e) {
        return null;
      }
      if (!cookieText) return null;
      for (const chunk of cookieText.split(";")) {
        const idx = chunk.indexOf("=");
        if (idx < 0) continue;
        const key = chunk.slice(0, idx).trim();
        const value = chunk.slice(idx + 1).trim();
        if (!value) continue;
        const kind = this.fieldKind(key);
        if (kind) {
          best = this.considerBest(
            best,
            this.buildBinding(
              kind,
              value,
              `cookie.${key}`,
              kind === "phone" ? 100 : 90
            )
          );
          continue;
        }
        if (
          /^(?:uid|userid|user_id|uuid|client_id|clientId|visitor_id|visitorId|device_id|deviceId|x-zp-client-id|zlclientid|zl_client_id)$/i.test(
            key
          )
        ) {
          best = this.considerBest(
            best,
            this.buildBinding("id", value, `cookie.${key}`, 35)
          );
        }
      }
      return best;
    },

    readDom() {
      let best = null;
      try {
        const attrMap = {
          "data-userid": "id",
          "data-user-id": "id",
          "data-uid": "id",
          "data-geek-id": "id",
          "data-geekid": "id",
          "data-encrypt-user-id": "id",
          "data-encrypt-uid": "id",
          "data-account-id": "id",
          "data-accountid": "id",
          "data-candidate-id": "id",
          "data-member-id": "id",
          "data-username": "id",
          "data-email": "id",
          "data-phone": "phone",
          "data-mobile": "phone",
          "data-tel": "phone",
          "data-phone-number": "phone",
        };
        for (const [attr, kind] of Object.entries(attrMap)) {
          const nodes = document.querySelectorAll(`[${attr}]`);
          for (let i = 0; i < nodes.length && i < 20; i++) {
            const value = nodes[i].getAttribute(attr);
            best = this.considerBest(
              best,
              this.buildBinding(
                kind,
                value,
                `dom.${attr}`,
                kind === "phone" ? 96 : 88
              )
            );
          }
        }
        const metas = document.querySelectorAll(
          "meta[name], meta[property], meta[itemprop]"
        );
        for (const meta of metas) {
          const key =
            meta.getAttribute("name") ||
            meta.getAttribute("property") ||
            meta.getAttribute("itemprop") ||
            "";
          const kind = this.fieldKind(key);
          if (kind) {
            best = this.considerBest(
              best,
              this.buildBinding(
                kind,
                meta.getAttribute("content"),
                `meta.${key}`,
                kind === "phone" ? 90 : 85
              )
            );
          }
        }
      } catch (e) {
        // ignore
      }
      return best;
    },

    readInlineJson() {
      let best = null;
      const globalNames = [
        "userInfo",
        "currentUser",
        "loginUser",
        "accountInfo",
        "geekInfo",
        "candidateInfo",
        "__USER_INFO__",
        "__userInfo",
        "__INITIAL_STATE__",
        "__NEXT_DATA__",
        "__NUXT__",
      ];
      for (const name of globalNames) {
        try {
          const val = window[name];
          if (!val || typeof val !== "object") continue;
          const trusted = !["__INITIAL_STATE__", "__NEXT_DATA__", "__NUXT__"].includes(
            name
          );
          best = this.considerBest(
            best,
            this.extractFromObject(val, {
              trustedPhone: trusted,
              baseScore: trusted ? 94 : 62,
              source: `window.${name}`,
              maxDepth: 6,
              maxVisit: 1200,
            })
          );
        } catch (e) {
          // ignore
        }
      }
      const scriptIds = ["__NEXT_DATA__", "__NUXT_DATA__", "__INITIAL_STATE__"];
      for (const id of scriptIds) {
        try {
          const el = document.getElementById(id);
          if (!el) continue;
          const text = (el.textContent || "").trim();
          if (!text || text.length > 3000000) continue;
          const obj = JSON.parse(text);
          best = this.considerBest(
            best,
            this.extractFromObject(obj, {
              trustedPhone: false,
              baseScore: 62,
              source: `script#${id}`,
              maxDepth: 6,
              maxVisit: 1200,
            })
          );
        } catch (e) {
          // ignore
        }
      }
      return best;
    },

    scanAll() {
      let best = null;
      for (const fn of [
        this.readStorage,
        this.readCookies,
        this.readDom,
        this.readInlineJson,
      ]) {
        try {
          best = this.considerBest(best, fn.call(this));
        } catch (e) {
          // ignore
        }
      }
      return best;
    },

    remember(binding, force = false) {
      if (!binding) return;
      if (!this._cached || force || binding.score >= this._cached.score) {
        this._cached = { ...binding, at: Date.now() };
      }
      try {
        sessionStorage.setItem(
          this.STORAGE_KEY,
          JSON.stringify({
            type: this._cached.type,
            value: this._cached.value,
            hash: this._cached.hash,
            mask: this._cached.mask,
            source: this._cached.source,
            at: Date.now(),
          })
        );
      } catch (e) {
        // ignore
      }
    },

    readCache() {
      try {
        if (this._cached && Date.now() - this._cached.at < this.TTL) {
          return this._cached;
        }
        const raw = sessionStorage.getItem(this.STORAGE_KEY);
        if (!raw) return null;
        const data = JSON.parse(raw);
        if (!data || !data.hash) return null;
        if (!data.at || Date.now() - data.at > this.TTL) return null;
        const binding = {
          type: data.type || "id",
          value: data.value || "",
          hash: data.hash,
          mask:
            data.mask ||
            this.maskValue(data.type || "id", data.value || ""),
          source: data.source || "cache",
          score: 25,
          boundDeviceId: `vahd_${data.hash}`,
          at: data.at,
        };
        this._cached = binding;
        return binding;
      } catch (e) {
        return null;
      }
    },

    get() {
      const live = this.scanAll();
      if (live) {
        this.remember(live, true);
        return { ...live, at: Date.now() };
      }
      if (!this._probed) {
        this._probed = true;
        try {
          this.probePlatformUserInfo();
        } catch (e) {
          // ignore
        }
      }
      return this.readCache();
    },

    getAllCandidates() {
      const collected = [];
      this._collector = collected;
      try {
        this.scanAll();
      } finally {
        this._collector = null;
      }
      const map = new Map();
      for (const candidate of collected) {
        if (!candidate || !candidate.hash) continue;
        const existing = map.get(candidate.hash);
        if (!existing || candidate.score > existing.score) {
          map.set(candidate.hash, candidate);
        }
      }
      return Array.from(map.values()).sort((a, b) => b.score - a.score);
    },

    getHash() {
      const b = this.get();
      return b ? b.hash : "";
    },

    getBoundDeviceId() {
      const b = this.get();
      return b ? b.boundDeviceId : "";
    },

    getDisplayText() {
      const b = this.get();
      if (!b) return "";
      const label = b.type === "phone" ? "手机号" : "账号 ID";
      return `${label} ${b.mask}`;
    },

    isIdentityUrl(url) {
      const text = String(url || "");
      if (!text) return false;
      if (
        /\/(?:joblist|job\/detail|search|recommend\/job|chat|message|conversation|greet|apply|resume\/detail)/i.test(
          text
        )
      ) {
        return false;
      }
      return /(?:user(?:info|_info|[-_]?info|\/info|\/detail|\/center|\/profile|\/basic|\/get)|getuserinfo|account(?:info|_info|\/info|\/detail|\/profile|\/get)|passport\/|candidate(?:info|\/info|\/detail|\/profile)|member(?:info|\/info|\/detail)|profile(?:info|\/info|\/detail)|whoami|currentuser|current_user|loginstatus|login\/status|getloginuser|personal(?:info|\/info|\/center))/i.test(
        text
      );
    },

    consumeNetworkPayload(url, payload) {
      try {
        const obj = payload && typeof payload === "object" ? payload : null;
        if (!obj) return;
        const binding = this.extractFromObject(obj, {
          trustedPhone: true,
          trustedId: true,
          baseScore: 96,
          source: `network:${String(url || "").split("?")[0].slice(-60)}`,
          maxDepth: 6,
          maxVisit: 900,
        });
        if (binding) this.remember(binding, true);
      } catch (e) {
        // ignore
      }
    },

    probePlatformUserInfo() {
      const urls =
        {
          boss: [
            "/wapi/zpgeek/user/info.json",
            "/wapi/zpgeek/geek/info.json",
            "/wapi/zpgeek/user/getUserInfo.json",
            "/wapi/zpgeek/geek/getUserInfo.json",
          ],
          zhilian: [
            "/api/user/info",
            "/c/i/user/detail",
            "https://fe-api.zhaopin.com/c/i/user/detail",
            "/api/user/getUserInfo",
          ],
          liepin: [
            "/api/com.liepin.crawler.user.get-user-info",
            "https://api-c.liepin.com/api/com.liepin.crawler.user.get-user-info",
            "/api/user/info",
          ],
          "51job": [
            "/api/user/info",
            "/api/account/info",
            "/openapi/user/info",
            "/api/user/getUserInfo",
          ],
          yupao: [
            "/api/user/info",
            "/api/user/getUserInfo",
            "/api/account/info",
            "/api/user/profile",
          ],
        }[ACTIVATION_PRODUCT] || ["/api/user/info"];
      if (typeof fetch !== "function") return;
      urls.forEach((url) => {
        try {
          fetch(url, {
            credentials: "include",
            headers: { Accept: "application/json" },
          })
            .then((res) => (res && res.ok ? res.json() : null))
            .then((data) => {
              if (data) this.consumeNetworkPayload(url, data);
            })
            .catch(() => {});
        } catch (e) {
          // ignore
        }
      });
    },

    install() {
      if (this._installed) return;
      this._installed = true;
      try {
        const originalOpen = XMLHttpRequest.prototype.open;
        const originalSend = XMLHttpRequest.prototype.send;
        XMLHttpRequest.prototype.open = function (method, url, ...args) {
          this._vahAccountUrl = String(url || "");
          return originalOpen.apply(this, [method, url, ...args]);
        };
        XMLHttpRequest.prototype.send = function (...args) {
          const url = this._vahAccountUrl || "";
          if (AccountIdentity.isIdentityUrl(url)) {
            this.addEventListener(
              "loadend",
              function () {
                try {
                  const payload =
                    this.response && typeof this.response === "object"
                      ? this.response
                      : JSON.parse(this.responseText || "{}");
                  AccountIdentity.consumeNetworkPayload(url, payload);
                } catch (e) {
                  // ignore
                }
              },
              { once: true }
            );
          }
          return originalSend.apply(this, args);
        };
        const originalFetch = window.fetch;
        if (typeof originalFetch === "function") {
          window.fetch = function (...args) {
            const input = args[0];
            const url =
              typeof input === "string"
                ? input
                : input?.url || input?.href || "";
            const promise = originalFetch.apply(this, args);
            if (
              AccountIdentity.isIdentityUrl(url) &&
              promise &&
              typeof promise.then === "function"
            ) {
              return promise.then((response) => {
                try {
                  const finalUrl = (response && response.url) || url;
                  if (AccountIdentity.isIdentityUrl(finalUrl)) {
                    response
                      .clone()
                      .json()
                      .then((payload) =>
                        AccountIdentity.consumeNetworkPayload(finalUrl, payload)
                      )
                      .catch(() => {});
                  }
                } catch (e) {
                  // ignore
                }
                return response;
              });
            }
            return promise;
          };
        }
      } catch (e) {
        // ignore
      }
    },
  };

  AccountIdentity.install();

  // ==================== 激活信息跨子域同步（Cookie 镜像） ====================
  const ActivationStore = {
    COOKIE_PREFIX: "vahvip_",
    REVOKED_COOKIE: "vahvip_revoked",
    REVOKED_TTL_MS: 7 * 86400 * 1000,
    KEYS: [
      "activationStatus",
      "activationDate",
      "cardKey",
      "activationPlan",
      "activationLicense",
      "activationExpiresAt",
      "activationLastVerifiedAt",
      "activationAccountHash",
      "activationAccountHashes",
      "activationAccountMask",
      VAH_DEVICE_KEY,
    ],

    getCookieDomain() {
      try {
        const host = String(location.hostname || "").toLowerCase();
        if (!host || host === "localhost" || /^[\d.]+$/.test(host)) return "";
        const parts = host.split(".");
        if (parts.length < 2) return "";
        return "." + parts.slice(-2).join(".");
      } catch (e) {
        return "";
      }
    },

    cookieName(key) {
      return (
        this.COOKIE_PREFIX + String(key || "").replace(/[^A-Za-z0-9_]/g, "_")
      );
    },

    readCookieValue(name) {
      try {
        const cookies = String(document.cookie || "").split(";");
        for (const chunk of cookies) {
          const idx = chunk.indexOf("=");
          if (idx < 0) continue;
          if (chunk.slice(0, idx).trim() === name) {
            const raw = chunk.slice(idx + 1).trim();
            try {
              return decodeURIComponent(raw);
            } catch (e) {
              return raw;
            }
          }
        }
      } catch (e) {
        // ignore
      }
      return null;
    },

    writeCookieValue(name, value, ttlMs) {
      try {
        const domain = this.getCookieDomain();
        const maxAge = Math.floor(
          (ttlMs || 400 * 86400 * 1000) / 1000
        );
        let cookie = `${name}=${encodeURIComponent(
          String(value)
        )}; path=/; max-age=${maxAge}; SameSite=Lax`;
        if (domain) cookie += `; domain=${domain}`;
        if (location.protocol === "https:") cookie += "; Secure";
        document.cookie = cookie;
      } catch (e) {
        // ignore
      }
    },

    deleteCookieValue(name) {
      try {
        const domain = this.getCookieDomain();
        let cookie = `${name}=; path=/; max-age=0; SameSite=Lax`;
        if (domain) cookie += `; domain=${domain}`;
        if (location.protocol === "https:") cookie += "; Secure";
        document.cookie = cookie;
      } catch (e) {
        // ignore
      }
    },

    isRevoked() {
      const value = this.readCookieValue(this.REVOKED_COOKIE);
      const until = Number(value || 0);
      return Number.isFinite(until) && until > Date.now();
    },

    getItem(key) {
      const cookieVal = this.readCookieValue(this.cookieName(key));
      if (cookieVal !== null) {
        try {
          localStorage.setItem(key, cookieVal);
        } catch (e) {
          // ignore
        }
        return cookieVal;
      }
      if (key !== VAH_DEVICE_KEY && this.isRevoked()) {
        try {
          localStorage.removeItem(key);
        } catch (e) {
          // ignore
        }
        return null;
      }
      let localVal = null;
      try {
        localVal = localStorage.getItem(key);
      } catch (e) {
        localVal = null;
      }
      if (localVal !== null && localVal !== "") {
        this.writeCookieValue(this.cookieName(key), localVal);
        return localVal;
      }
      return null;
    },

    setItem(key, value) {
      const text = String(value == null ? "" : value);
      try {
        localStorage.setItem(key, text);
      } catch (e) {
        // ignore
      }
      this.writeCookieValue(this.cookieName(key), text);
      this.deleteCookieValue(this.REVOKED_COOKIE);
    },

    removeItem(key) {
      try {
        localStorage.removeItem(key);
      } catch (e) {
        // ignore
      }
      this.deleteCookieValue(this.cookieName(key));
    },

    markRevoked() {
      this.writeCookieValue(
        this.REVOKED_COOKIE,
        String(Date.now() + this.REVOKED_TTL_MS),
        this.REVOKED_TTL_MS
      );
    },

    clearActivationData() {
      for (const key of this.KEYS) {
        if (key === VAH_DEVICE_KEY) continue;
        try {
          localStorage.removeItem(key);
        } catch (e) {
          // ignore
        }
        this.deleteCookieValue(this.cookieName(key));
      }
      this.markRevoked();
    },
  };

  class ActivationManager {
    static gmFetch(url, options = {}) {
      return new Promise((resolve, reject) => {
        GM_xmlhttpRequest({
          method: options.method || "GET",
          url: url,
          headers: options.headers || {},
          data: options.data,
          timeout: options.timeout || CONFIG.API.TIMEOUT,
          onload: (response) => {
            resolve({
              ok: response.status >= 200 && response.status < 300,
              status: response.status,
              responseText: response.responseText || "",
              json: async () => JSON.parse(response.responseText),
              text: async () => response.responseText,
            });
          },
          onerror: (error) => {
            const msg =
              (error && (error.error || error.message)) || "Unknown error";
            reject(new Error(`网络请求失败: ${msg}`));
          },
          ontimeout: () => {
            reject(new Error("请求超时，请检查网络后重试"));
          },
        });
      });
    }

    static getAccountBinding() {
      try {
        return typeof AccountIdentity !== "undefined"
          ? AccountIdentity.get()
          : null;
      } catch (e) {
        return null;
      }
    }

    static getAccountCandidates() {
      try {
        if (typeof AccountIdentity === "undefined") return [];
        const list =
          typeof AccountIdentity.getAllCandidates === "function"
            ? AccountIdentity.getAllCandidates()
            : [AccountIdentity.get()].filter(Boolean);
        return list
          .filter((item) => item && item.hash && item.score >= 80)
          .sort((a, b) => b.score - a.score);
      } catch (e) {
        return [];
      }
    }

    static getStoredAccountHashes() {
      const hashes = [];
      const add = (value) => {
        const text = String(value || "").trim().toLowerCase();
        if (/^[0-9a-f]{32}$/.test(text) && !hashes.includes(text)) {
          hashes.push(text);
        }
      };
      try {
        const raw = ActivationStore.getItem("activationAccountHashes");
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) parsed.forEach(add);
        }
      } catch (e) {
        // ignore
      }
      try {
        add(ActivationStore.getItem("activationAccountHash"));
      } catch (e) {
        // ignore
      }
      return hashes;
    }

    static persistAccountHashes(hashes, primaryHash, mask) {
      const unique = [];
      const add = (value) => {
        const text = String(value || "").trim().toLowerCase();
        if (/^[0-9a-f]{32}$/.test(text) && !unique.includes(text)) {
          unique.push(text);
        }
      };
      (hashes || []).forEach(add);
      if (primaryHash) {
        const p = String(primaryHash).trim().toLowerCase();
        if (/^[0-9a-f]{32}$/.test(p)) {
          if (!unique.includes(p)) unique.unshift(p);
          ActivationStore.setItem("activationAccountHash", p);
        }
      }
      ActivationStore.setItem(
        "activationAccountHashes",
        JSON.stringify(unique.slice(0, 30))
      );
      if (mask) ActivationStore.setItem("activationAccountMask", mask);
    }

    static getAccountMatch() {
      const candidates = this.getAccountCandidates();
      const liveHashes = candidates.map((item) => item.hash);
      const storedHashes = this.getStoredAccountHashes();
      const storedSet = new Set(storedHashes);
      const matched = liveHashes.filter((hash) => storedSet.has(hash));
      return {
        primary: candidates[0] || null,
        candidates,
        liveHashes,
        storedHashes,
        matched,
        hasLive: liveHashes.length > 0,
        hasStored: storedHashes.length > 0,
      };
    }

    static evaluateAccountBinding(payload, persist = false) {
      const baseDeviceId = this.getBaseDeviceId();
      const licensedDeviceId = String((payload && payload.d) || "");
      const licensedMatch = /^vahd_([0-9a-f]{32})$/i.exec(licensedDeviceId);
      const licensedHash = licensedMatch
        ? licensedMatch[1].toLowerCase()
        : "";
      const match = this.getAccountMatch();
      const result = {
        valid: false,
        match,
        licensedHash,
        baseDeviceId,
        licensedDeviceId,
        isLegacy: licensedDeviceId === baseDeviceId,
      };
      if (!match.hasLive) return result;
      const liveSet = new Set(match.liveHashes.map((h) => h.toLowerCase()));
      const storedSet = new Set(match.storedHashes.map((h) => h.toLowerCase()));
      if (result.isLegacy) {
        result.valid = match.hasStored
          ? match.liveHashes.some((h) => storedSet.has(String(h).toLowerCase()))
          : true;
      } else if (licensedHash) {
        result.valid = match.hasStored
          ? match.liveHashes.some((h) => storedSet.has(String(h).toLowerCase())) &&
            (storedSet.has(licensedHash) || liveSet.has(licensedHash))
          : liveSet.has(licensedHash);
      }
      if (result.valid && persist && match.primary) {
        const merged = [
          ...match.storedHashes,
          ...match.liveHashes,
          ...(licensedHash ? [licensedHash] : []),
        ];
        this.persistAccountHashes(
          merged,
          licensedHash || match.primary.hash,
          match.primary.mask || ""
        );
      }
      return result;
    }

    static getAccountBoundDeviceId() {
      const binding = this.getAccountBinding();
      return binding && binding.hash ? `vahd_${binding.hash}` : "";
    }

    static getDeviceId() {
      const bound = this.getAccountBoundDeviceId();
      return bound || this.getBaseDeviceId();
    }

    static getBaseDeviceId() {
      try {
        let id = ActivationStore.getItem(VAH_DEVICE_KEY);
        if (!id || !/^[A-Za-z0-9_-]{8,80}$/.test(id)) {
          const bytes = new Uint8Array(16);
          if (typeof crypto !== "undefined" && crypto.getRandomValues) {
            crypto.getRandomValues(bytes);
          } else {
            for (let i = 0; i < bytes.length; i++) {
              bytes[i] = Math.floor(Math.random() * 256);
            }
          }
          const hex = Array.from(bytes)
            .map((b) => b.toString(16).padStart(2, "0"))
            .join("");
          id = "vahd_" + hex;
          ActivationStore.setItem(VAH_DEVICE_KEY, id);
        }
        return id;
      } catch (e) {
        if (!this._memoryDeviceId) {
          this._memoryDeviceId =
            "vahd_" +
            Math.random().toString(36).slice(2) +
            Date.now().toString(36);
        }
        return this._memoryDeviceId;
      }
    }

    static decodeLicensePayload(license) {
      try {
        const text = String(license || "").trim();
        const idx = text.indexOf(".");
        if (idx <= 0) return null;
        const body = text.slice(0, idx);
        const sig = text.slice(idx + 1);
        if (!/^[0-9A-Fa-f]{32}$/.test(sig)) return null;
        const b64 = body.replace(/-/g, "+").replace(/_/g, "/");
        const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
        const bin = atob(padded);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const payload = JSON.parse(new TextDecoder().decode(bytes));
        if (!payload || typeof payload !== "object") return null;
        return payload;
      } catch (e) {
        return null;
      }
    }

    static clearActivationStorage() {
      try {
        ActivationStore.removeItem("activationReceipt");
        ActivationStore.removeItem("usedMonthlyKeys");
        ActivationStore.clearActivationData();
      } catch (e) {
        // 忽略存储异常
      }
    }

    static async activateWithCardKey(cardKey) {
      try {
        const normalized = String(cardKey || "")
          .trim()
          .toUpperCase();

        if (!this.validateCardKey(normalized)) {
          throw new Error("激活卡密格式有误");
        }

        const accountBinding = this.getAccountBinding();
        if (!accountBinding || !accountBinding.hash) {
          const error = new Error(
            "无法识别当前登录账号，请先登录账号后再激活 VIP"
          );
          error.code = "account_required";
          throw error;
        }
        const accountCandidates = this.getAccountCandidates();
        const accountHashes = [];
        accountCandidates.forEach((item) => {
          if (item && item.hash && !accountHashes.includes(item.hash)) {
            accountHashes.push(item.hash);
          }
        });
        if (!accountHashes.includes(accountBinding.hash)) {
          accountHashes.unshift(accountBinding.hash);
        }
        const deviceId = `vahd_${accountBinding.hash}`;
        let payload = null;
        try {
          const response = await this.gmFetch(
            `${ACTIVATION_API_BASE}/api/redeem`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              data: JSON.stringify({
                cardKey: normalized,
                deviceId,
                product: ACTIVATION_PRODUCT,
                accountId: accountBinding.hash,
                accountHashes: accountHashes,
                accountType: accountBinding.type,
                accountBound: true,
              }),
              timeout: 15000,
            }
          );
          let data = null;
          try {
            data = JSON.parse(response.responseText || "{}");
          } catch (e) {
            data = null;
          }
          if (!response.ok || !data || !data.ok || !data.data) {
            const message =
              (data && data.message) || "激活失败，请稍后重试";
            const error = new Error(message);
            error.code = data && data.code;
            throw error;
          }
          payload = data.data;
        } catch (error) {
          if (error && error.code) throw error;
          throw new Error(
            `无法连接激活服务器：${
              error && error.message ? error.message : "请检查网络后重试"
            }`
          );
        }

        const plan = payload.plan === "monthly" ? "monthly" : "permanent";
        const activatedAt = payload.activatedAt || new Date().toISOString();
        const expiresAt = plan === "monthly" ? payload.expiresAt || "" : "";
        const license = String(payload.license || "");
        const licensePayload = this.decodeLicensePayload(license);
        if (
          !license ||
          !licensePayload ||
          licensePayload.v !== 3 ||
          String(licensePayload.d || "") !== deviceId
        ) {
          throw new Error(
            "激活服务器返回的授权与当前账号不匹配，请稍后重试"
          );
        }

        state.activation.isActivated = true;
        state.activation.activatedAt = activatedAt;
        state.activation.cardKey = normalized;
        state.activation.plan = plan;
        state.activation.expiresAt = expiresAt;
        state.activation.expiredAt = "";

        ActivationStore.setItem("activationStatus", "true");
        ActivationStore.setItem("activationDate", activatedAt);
        ActivationStore.setItem("cardKey", normalized);
        ActivationStore.setItem("activationPlan", plan);
        ActivationStore.setItem("activationLicense", license);
        ActivationStore.setItem(
          "activationLastVerifiedAt",
          String(Date.now())
        );
        this.persistAccountHashes(
          accountHashes,
          accountBinding.hash,
          accountBinding.mask || ""
        );
        ActivationStore.removeItem("activationReceipt");
        ActivationStore.removeItem("usedMonthlyKeys");
        if (expiresAt) {
          ActivationStore.setItem("activationExpiresAt", expiresAt);
        } else {
          ActivationStore.removeItem("activationExpiresAt");
        }

        return {
          plan,
          expiresAt,
          version: 3,
          legacy: !!payload.legacy,
        };
      } catch (error) {
        ErrorHandler.handle(error, "ActivationManager.activateWithCardKey");
        throw error;
      }
    }

    static validateCardKey(cardKey) {
      const normalized = String(cardKey || "")
        .trim()
        .toUpperCase();
      return (
        /^V3[BZU][MP][A-Z0-9]{16}[0-9A-F]{16}$/.test(normalized) ||
        /^V2[MP][A-Z0-9]{33}$/.test(normalized) ||
        /^[A-Z0-9]{32}$/.test(normalized)
      );
    }

    static checkActivationStatus() {
      const activationStatus = ActivationStore.getItem("activationStatus");
      const activationDate = ActivationStore.getItem("activationDate");
      const cardKey = String(ActivationStore.getItem("cardKey") || "")
        .trim()
        .toUpperCase();
      const storedPlan = ActivationStore.getItem("activationPlan") || "permanent";
      const expiresAt = ActivationStore.getItem("activationExpiresAt") || "";
      const licenseRaw = String(
        ActivationStore.getItem("activationLicense") || ""
      ).trim();

      const invalidate = () => {
        state.activation.isActivated = false;
        state.activation.cardKey = cardKey;
        state.activation.plan = storedPlan;
        this.clearActivationStorage();
        return false;
      };

      if (activationStatus !== "true" || !cardKey || !licenseRaw) {
        state.activation.isActivated = false;
        return false;
      }

      const payload = this.decodeLicensePayload(licenseRaw);
      if (!payload || payload.v !== 3) {
        return invalidate();
      }
      const accountCheck = this.evaluateAccountBinding(payload, true);
      if (!accountCheck.valid) {
        state.activation.isActivated = false;
        return false;
      }
      if (
        payload.p !== ACTIVATION_PRODUCT ||
        payload.plan !== storedPlan
      ) {
        return invalidate();
      }
      if ((payload.at || "") !== activationDate) {
        return invalidate();
      }

      if (storedPlan === "monthly") {
        const expiry = new Date(expiresAt).getTime();
        if (
          !expiresAt ||
          !Number.isFinite(expiry) ||
          expiry <= Date.now() ||
          (payload.exp || "") !== expiresAt
        ) {
          state.activation.isActivated = false;
          state.activation.plan = "monthly";
          state.activation.expiredAt = expiresAt;
          state.activation.cardKey = cardKey;
          try {
            ActivationStore.setItem("activationStatus", "false");
          } catch (e) {
            // 忽略存储异常
          }
          return false;
        }
      }

      state.activation.isActivated = true;
      state.activation.activatedAt = activationDate;
      state.activation.cardKey = cardKey;
      state.activation.plan = storedPlan;
      state.activation.expiresAt = storedPlan === "monthly" ? expiresAt : "";
      state.activation.expiredAt = "";
      return true;
    }

    static async verifyActivationOnline(options = {}) {
      const force = !!options.force;
      const license = ActivationStore.getItem("activationLicense") || "";
      const cardKey = ActivationStore.getItem("cardKey") || "";
      if (
        !license ||
        !cardKey ||
        ActivationStore.getItem("activationStatus") !== "true"
      ) {
        return false;
      }
      const last = Number(
        ActivationStore.getItem("activationLastVerifiedAt") || 0
      );
      const interval = 10 * 60 * 1000;
      if (!force && Date.now() - last < interval) return true;

      const accountBinding = this.getAccountBinding();
      if (!accountBinding || !accountBinding.hash) {
        return false;
      }
      const licensePayload = this.decodeLicensePayload(license);
      if (!licensePayload || licensePayload.v !== 3) {
        return false;
      }
      const accountCheck = this.evaluateAccountBinding(licensePayload, true);
      if (!accountCheck.valid) {
        state.activation.isActivated = false;
        return false;
      }
      const deviceId = accountCheck.licensedDeviceId;
      try {
        const response = await this.gmFetch(
          `${ACTIVATION_API_BASE}/api/verify`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            data: JSON.stringify({
              license,
              deviceId,
              accountId: accountBinding.hash,
              accountType: accountBinding.type,
              accountBound: true,
            }),
            timeout: 10000,
          }
        );
        let data = null;
        try {
          data = JSON.parse(response.responseText || "{}");
        } catch (e) {
          data = null;
        }
        if (response.ok && data && data.ok) {
          ActivationStore.setItem(
            "activationLastVerifiedAt",
            String(Date.now())
          );
          if (data.data) {
            if (data.data.plan === "monthly" && data.data.expiresAt) {
              ActivationStore.setItem(
                "activationExpiresAt",
                data.data.expiresAt
              );
            }
            if (data.data.activatedAt) {
              ActivationStore.setItem("activationDate", data.data.activatedAt);
            }
          }
          return true;
        }
        if (
          data &&
          data.ok === false &&
          [400, 401, 403, 404].indexOf(response.status) >= 0
        ) {
          state.activation.isActivated = false;
          this.clearActivationStorage();
          if (typeof Core !== "undefined" && Core.log) {
            Core.log(
              `VIP 激活校验未通过：${
                data.message || "请重新激活"
              }，高级功能已锁定`
            );
          }
          if (typeof showNotification === "function") {
            showNotification(
              data.message || "VIP 激活已失效，请重新激活",
              "error"
            );
          }
          return false;
        }
        return true;
      } catch (error) {
        // 网络异常时保留本地缓存许可证（离线宽限），下次刷新再校验
        return true;
      }
    }

    static async initializeActivation() {
      // 兼容旧版本离线激活：若本地是旧版激活状态且没有新许可证，尝试向服务器首次核销迁移
      const hasLicense = !!ActivationStore.getItem("activationLicense");
      const legacyStatus = ActivationStore.getItem("activationStatus");
      const legacyKey = String(ActivationStore.getItem("cardKey") || "")
        .trim()
        .toUpperCase();
      if (
        (hasLicense || legacyStatus === "true") &&
        typeof AccountIdentity !== "undefined"
      ) {
        const waitStart = Date.now();
        while (
          AccountIdentity.getAllCandidates().length === 0 &&
          Date.now() - waitStart < 1500
        ) {
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
      }
      if (!hasLicense && legacyStatus === "true" && legacyKey) {
        try {
          await this.activateWithCardKey(legacyKey);
        } catch (error) {
          if (error && error.code && error.code !== "bad_request") {
            try {
              ActivationStore.setItem("activationStatus", "false");
              ActivationStore.removeItem("activationReceipt");
            } catch (e) {
              // 忽略存储异常
            }
          }
        }
      }
      const active = this.checkActivationStatus();
      if (active) {
        this.verifyActivationOnline({ force: true }).catch(() => {});
      }
      return active;
    }

    static refreshActivation() {
      const wasActive = !!state.activation.isActivated;
      const active = this.checkActivationStatus();
      if (wasActive && !active && typeof Core !== "undefined" && Core.log) {
        Core.log("VIP 激活校验未通过或已过期，高级功能已锁定");
      }
      if (active) {
        this.verifyActivationOnline().catch(() => {});
      }
      return active;
    }
  }

  class HRInteractionManager {
    /**
     * 处理HR交互
     * @param {string} hrKey - HR唯一标识
     * @returns {Promise<void>}
     */
    static async handleHRInteraction(hrKey) {
      const hasResponded = await this.hasHRResponded();

      if (!state.hrInteractions.sentGreetingsHRs.has(hrKey)) {
        await this._handleFirstInteraction(hrKey);
        return;
      }

      if (hasResponded) {
        await this._handleFollowUpResponse(hrKey);
      }
    }

    static async _handleFirstInteraction(hrKey) {
      Core.log(`首次沟通: ${hrKey}`);

      const sentGreeting = await this.sendGreetings(hrKey);
      if (sentGreeting) {
        StorageManager.addRecordWithLimit(
          CONFIG.STORAGE_KEYS.SENT_GREETINGS_HRS,
          hrKey,
          state.hrInteractions.sentGreetingsHRs,
          CONFIG.STORAGE_LIMITS.SENT_GREETINGS_HRS
        );
      }

      await this._handleResumeSending(hrKey);
    }

    static async _handleResumeSending(hrKey) {
      if (
        isVipActive() &&
        state.settings.useAutoSendResume &&
        !state.hrInteractions.sentResumeHRs.has(hrKey)
      ) {
        const sentResume = await this.sendResume();
        if (sentResume) {
          StorageManager.addRecordWithLimit(
            CONFIG.STORAGE_KEYS.SENT_RESUME_HRS,
            hrKey,
            state.hrInteractions.sentResumeHRs,
            CONFIG.STORAGE_LIMITS.SENT_RESUME_HRS
          );
        }
      }

      if (
        isVipActive() &&
        state.settings.useAutoSendImageResume &&
        !state.hrInteractions.sentImageResumeHRs.has(hrKey)
      ) {
        const sentImageResume = await this.sendImageResume();
        if (sentImageResume) {
          StorageManager.addRecordWithLimit(
            CONFIG.STORAGE_KEYS.SENT_IMAGE_RESUME_HRS,
            hrKey,
            state.hrInteractions.sentImageResumeHRs,
            CONFIG.STORAGE_LIMITS.SENT_IMAGE_RESUME_HRS
          );
        }
      }
    }

    static async _handleFollowUpResponse(hrKey) {
      if (this.hasCardMessage()) {
        const result = await this.handleCardMessage(hrKey);
        if (result && result.handled) {
          if (result.type === "resume") {
            state.hrInteractions.sentResumeHRs.add(hrKey);
            StatePersistence.saveState();
          }
          return;
        }
      }

      const lastMessage = await Core.getLastFriendMessageText();

      if (lastMessage && /简历|附件/.test(lastMessage)) {
        const handled = await this.handleResumeMention(
          hrKey,
          lastMessage,
          Core.getCurrentChatInfo ? Core.getCurrentChatInfo() : {}
        );
        if (handled) return;
      }
    }

    /**
     * 发送自定义回复
     * @param {string} replyText - 回复文本
     * @returns {Promise<boolean>} 是否发送成功
     */
    static async sendCustomReply(replyText) {
      try {
        const text = String(replyText || "");
        if (!text.trim()) return false;
        let inputBox = await Core.waitForElement(() =>
          document.querySelector(
            '#chat-input, .chat-input [contenteditable="true"], [class*="chat-input"] [contenteditable="true"], [class*="input-area"] [contenteditable="true"], [contenteditable="true"][role="textbox"], .chat-input textarea, [class*="chat-input"] textarea, textarea'
          )
        );
        if (!inputBox) {
          inputBox = document.querySelector(
            '#chat-input, .chat-input [contenteditable="true"], [class*="chat-input"] [contenteditable="true"], [class*="input-area"] [contenteditable="true"], [contenteditable="true"][role="textbox"], .chat-input textarea, [class*="chat-input"] textarea, textarea'
          );
        }
        if (!inputBox) {
          Core.log("未找到聊天输入框");
          return false;
        }

        inputBox.focus();
        const humanize = settings.humanizeMode !== false;

        if (
          inputBox.tagName === "TEXTAREA" ||
          inputBox.tagName === "INPUT"
        ) {
          const proto =
            inputBox.tagName === "TEXTAREA"
              ? HTMLTextAreaElement.prototype
              : HTMLInputElement.prototype;
          const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
          const applyValue = (value) => {
            if (setter) {
              setter.call(inputBox, value);
            } else {
              inputBox.value = value;
            }
            inputBox.dispatchEvent(
              new Event("input", { bubbles: true, cancelable: true })
            );
          };

          if (!humanize) {
            applyValue(text);
          } else {
            // 拟人化分段输入：模拟逐字键入
            applyValue("");
            let index = 0;
            while (index < text.length) {
              const step = 1 + Math.floor(Math.random() * 3);
              index = Math.min(text.length, index + step);
              applyValue(text.slice(0, index));
              await Core.delay(8 + Math.floor(Math.random() * 22));
            }
            if (inputBox.value !== text) applyValue(text);
          }
          inputBox.dispatchEvent(
            new Event("change", { bubbles: true, cancelable: true })
          );
        } else {
          inputBox.innerHTML = "";
          try {
            const range = document.createRange();
            range.selectNodeContents(inputBox);
            range.collapse(false);
            const selection = window.getSelection();
            if (selection) {
              selection.removeAllRanges();
              selection.addRange(range);
            }
          } catch (e) {
            // 忽略选区异常
          }

          if (!humanize) {
            const inserted = document.execCommand("insertText", false, text);
            if (!inserted || !(inputBox.textContent || "").replace(/\s+/g, "")) {
              inputBox.textContent = text;
              inputBox.dispatchEvent(
                new InputEvent("input", {
                  bubbles: true,
                  cancelable: true,
                  inputType: "insertText",
                  data: text,
                })
              );
            }
          } else {
            let index = 0;
            let usedExec = true;
            while (index < text.length) {
              const step = 1 + Math.floor(Math.random() * 3);
              const chunk = text.slice(index, Math.min(text.length, index + step));
              index += chunk.length;
              let ok = false;
              try {
                ok = document.execCommand("insertText", false, chunk);
              } catch (e) {
                ok = false;
              }
              if (!ok) {
                usedExec = false;
                break;
              }
              await Core.delay(8 + Math.floor(Math.random() * 24));
            }
            if (
              !usedExec ||
              !(inputBox.textContent || "").replace(/\s+/g, "")
            ) {
              inputBox.textContent = text;
              inputBox.dispatchEvent(
                new InputEvent("input", {
                  bubbles: true,
                  cancelable: true,
                  inputType: "insertText",
                  data: text,
                })
              );
            }
          }
        }

        // 发送前短暂停顿，避免“粘贴后瞬间发送”的机械特征
        await Core.delay(
          humanize
            ? 180 + Math.floor(Math.random() * 320)
            : Math.max(120, CONFIG.OPERATION_INTERVAL / 10)
        );

        const findSendButton = () => {
          const isVisible = (el) => {
            if (!el || !el.getBoundingClientRect) return false;
            try {
              const style = window.getComputedStyle(el);
              if (style.display === "none" || style.visibility === "hidden" || parseFloat(style.opacity) === 0) return false;
              const rect = el.getBoundingClientRect();
              return rect.width > 0 && rect.height > 0;
            } catch (e) {
              return false;
            }
          };
          const isUploadControl = (el) => {
            if (!el) return true;
            try {
              if (el.matches && el.matches('input[type="file"]')) return true;
              if (el.querySelector && el.querySelector('input[type="file"]')) return true;
              const info = `${el.id || ""} ${typeof el.className === "string" ? el.className : ""} ${el.getAttribute("title") || ""} ${el.getAttribute("aria-label") || ""}`.toLowerCase();
              if (/(sendimg|sendfile|send-img|send-file|upload|attach|emoji|file|image|img)/.test(info)) return true;
              const label = el.closest && el.closest("label");
              if (label && label.querySelector && label.querySelector('input[type="file"]')) return true;
            } catch (e) {
              return false;
            }
            return false;
          };
          const candidates = [];
          document.querySelectorAll("button, [role='button'], a, input[type='submit'], .btn-send, [class~='btn-send']").forEach((el) => {
            if (isUploadControl(el) || !isVisible(el)) return;
            if (el.disabled || el.getAttribute("aria-disabled") === "true") return;
            const cls = typeof el.className === "string" ? el.className.split(/\s+/).filter(Boolean) : [];
            const text = String(el.innerText || el.textContent || el.value || "").replace(/\s+/g, "").trim();
            if (cls.includes("btn-send") || /^(发送|发送消息|发送回复|send)$/i.test(text)) candidates.push(el);
          });
          return (
            candidates.find((el) => typeof el.className === "string" && el.className.split(/\s+/).includes("btn-send")) ||
            candidates[0] ||
            null
          );
        };
        const sendButton = findSendButton();
        const sendDisabled =
          sendButton &&
          (sendButton.disabled ||
            sendButton.getAttribute("aria-disabled") === "true" ||
            /disabled/i.test(String(sendButton.className || "")));

        if (sendButton && !sendDisabled) {
          await Core.simulateClick(sendButton);
        } else {
          const enterInit = {
            key: "Enter",
            code: "Enter",
            keyCode: 13,
            which: 13,
            bubbles: true,
            cancelable: true,
          };
          inputBox.dispatchEvent(new KeyboardEvent("keydown", enterInit));
          if (humanize) await Core.delay(40 + Math.floor(Math.random() * 60));
          inputBox.dispatchEvent(new KeyboardEvent("keypress", enterInit));
          if (humanize) await Core.delay(30 + Math.floor(Math.random() * 50));
          inputBox.dispatchEvent(new KeyboardEvent("keyup", enterInit));
        }

        return true;
      } catch (error) {
        ErrorHandler.handle(error, "HRInteractionManager.sendCustomReply");
        Core.log(`发送自定义回复出错: ${error.message}`);
        return false;
      }
    }

    static async hasHRResponded() {
      await Core.delay(state.settings.actionDelays.click);

      const chatContainer = zlGetChatContainer();
      if (!chatContainer) return false;

      const friendMessages = zlGetChatMessageNodes().filter((el) =>
        zlIsFriendMessage(el)
      );
      return friendMessages.length > 0;
    }

    static hasCardMessage() {
      try {
        const chatContainer = zlGetChatContainer();
        if (!chatContainer) return false;

        const friendMessages = zlGetChatMessageNodes().filter((el) =>
          zlIsFriendMessage(el)
        );
        if (friendMessages.length === 0) return false;

        const lastMessageEl = friendMessages[friendMessages.length - 1];
        const cardWrap = lastMessageEl.querySelector(".message-card-wrap");
        return cardWrap !== null;
      } catch (error) {
        Core.log(`检测卡片消息出错: ${error.message}`);
        return false;
      }
    }

    static async handleCardMessage(hrKey) {
      try {
        const chatContainer = zlGetChatContainer();
        if (!chatContainer) {
          Core.log("未找到聊天容器");
          return { handled: false, type: "unknown" };
        }

        const friendMessages = zlGetChatMessageNodes().filter((el) =>
          zlIsFriendMessage(el)
        );
        if (friendMessages.length === 0) {
          Core.log("未找到HR消息");
          return { handled: false, type: "unknown" };
        }

        const lastMessageEl = friendMessages[friendMessages.length - 1];
        const cardWrap = lastMessageEl.querySelector(".message-card-wrap");
        const cardText = cardWrap
          ? String(cardWrap.textContent || "").replace(/\s+/g, " ").trim()
          : "";
        const fullText = `${cardText} ${AIService.extractMessageText(
          lastMessageEl
        )}`;
        const isResumeCard = /简历|附件|求职简历/.test(fullText);
        const isContactCard = /联系方式|微信|电话|交换/.test(fullText);
        const cardType = isResumeCard
          ? "resume"
          : isContactCard
          ? "contact"
          : "other";

        const cardButtons = lastMessageEl.querySelectorAll(
          ".card-btn, .message-card-wrap button, .message-card-wrap .btn, .message-card-wrap [class*='btn']"
        );

        if (!cardButtons || cardButtons.length === 0) {
          Core.log("未找到卡片按钮");
          return { handled: false, type: cardType };
        }

        let clicked = false;
        for (const btn of cardButtons) {
          const btnText = String(btn.textContent || "").trim();
          if (/^(同意|接受|允许|确认|确定)$/.test(btnText) || btnText.includes("同意")) {
            await Core.simulateClick(btn);
            await Core.delay(state.settings.actionDelays.click);
            clicked = true;
            break;
          }
        }

        if (!clicked) {
          Core.log(`未找到"同意"按钮`);
          return { handled: false, type: cardType };
        }

        if (isResumeCard) {
          Core.log("已同意 HR 的简历请求卡片");
        } else if (isContactCard) {
          Core.log("已同意交换联系方式卡片");
        } else {
          Core.log("已同意 HR 卡片请求");
        }
        return { handled: true, type: cardType, cardText };
      } catch (error) {
        Core.log(`处理卡片消息出错: ${error.message}`);
        return { handled: false, type: "unknown" };
      }
    }

    /**
     * HR 消息提到“简历”时的智能处理：优先同意简历请求卡片，否则智能匹配岗位并发送附件简历
     * @returns {Promise<boolean>} 是否已完成处理（true 时调用方不再重复 AI 回复）
     */
    static async handleResumeMention(hrKey, messageText = "", meta = {}) {
      try {
        if (!state.activation.isActivated) return false;
        const autoResumeOnMention = !!settings.autoResumeOnMention;
        const autoSendResume = !!settings.useAutoSendResume;
        if (!autoResumeOnMention && !autoSendResume) return false;

        if (state.hrInteractions.sentResumeHRs.has(hrKey)) {
          Core.log("该对话已发送过简历，跳过重复发送");
          return false;
        }

        Core.log('HR 提到"简历"，触发智能简历处理');

        if (this.hasCardMessage()) {
          const cardResult = await this.handleCardMessage(hrKey);
          if (cardResult && cardResult.handled) {
            state.hrInteractions.sentResumeHRs.add(hrKey);
            StatePersistence.saveState();
            ApplicationStore.markResumeSent({ ...meta, hrKey });
            Core.log("已自动同意 HR 的简历请求卡片");
            return true;
          }
        }

        Core.log("正在智能匹配岗位并发送附件简历...");
        const sent = await this.sendResume();
        if (sent) {
          state.hrInteractions.sentResumeHRs.add(hrKey);
          StatePersistence.saveState();
          ApplicationStore.markResumeSent({ ...meta, hrKey });
          Core.log("已自动发送附件简历（已按岗位智能匹配）");
          return true;
        }

        Core.log("自动发送简历失败，将继续由 AI 回复处理");
        return false;
      } catch (error) {
        Core.log(`处理简历请求出错: ${error.message}`);
        return false;
      }
    }

    static async sendGreetings(hrKey) {
      try {
        // 优先尝试基于简历 + 岗位生成个性化自我介绍（VIP）
        if (
          settings.dynamicGreeting &&
          state.activation.isActivated &&
          typeof ResumeManager !== "undefined"
        ) {
          const resume = ResumeManager.getActiveResume();
          const config = AIService.getConfig();
          if (resume && config.baseUrl && config.apiKey && config.model) {
            try {
              Core.log("正在结合简历与岗位生成个性化自我介绍...");
              const chatInfo = Core.getCurrentChatInfo
                ? Core.getCurrentChatInfo()
                : { company: "" };
              const text = await AIService.generateGreeting({
                jobTitle: Core.getPositionName() || "目标岗位",
                company: chatInfo.company || "",
              });
              if (text) {
                const sent = await this.sendCustomReply(text);
                if (sent) {
                  Core.log(
                    `发送个性化自我介绍: ${text.slice(0, 80)}${
                      text.length > 80 ? "..." : ""
                    }`
                  );
                  await Core.delay(state.settings.actionDelays.click);
                  return true;
                }
              }
            } catch (error) {
              Core.log(
                `个性化自我介绍生成失败: ${error.message}，改用预设自我介绍`
              );
            }
          }
        }

        if (
          !state.settings.greetingsList ||
          state.settings.greetingsList.length === 0
        ) {
          return false;
        }

        for (let i = 0; i < state.settings.greetingsList.length; i++) {
          const greeting = state.settings.greetingsList[i];
          if (!greeting.content || !greeting.content.trim()) {
            continue;
          }
          Core.log(
            `发送自我介绍：第${i + 1}条/共${state.settings.greetingsList.length}条`
          );
          await this.sendCustomReply(greeting.content);
          await Core.delay(state.settings.actionDelays.click);
        }

        return true;
      } catch (error) {
        Core.log(`发送自我介绍出错: ${error.message}`);
        return false;
      }
    }

    static _getResumeItemName(item) {
      if (!item) return "";
      const nameEl = item.querySelector(
        ".resume-name, [class*='resume-name'], [class*='resume-title'], [class*='name']"
      );
      return String(
        nameEl?.textContent || nameEl?.getAttribute("title") || item.textContent || ""
      )
        .replace(/\s+/g, " ")
        .trim();
    }

    static _findMatchingResume(resumeItems, positionName, libraryResume = null) {
      try {
        const positionNameLower = String(positionName || "").toLowerCase();
        if (!positionNameLower) return null;
        const twoCharKeywords = Core.extractTwoCharKeywords(positionNameLower);
        const jobTokens =
          typeof ResumeManager !== "undefined"
            ? ResumeManager.getJobTokens(positionName)
            : [];
        const libName = libraryResume
          ? String(libraryResume.name || "")
              .replace(/\.[^.]+$/, "")
              .toLowerCase()
          : "";
        const libProfile = libraryResume?.profile || {};
        const libKeywords = [
          ...(libProfile.targetPositions || []),
          ...(libProfile.skills || []),
        ]
          .map((s) => String(s || "").toLowerCase())
          .filter((s) => s.length >= 2);

        let bestItem = null;
        let bestScore = 0;
        let bestReason = "";

        resumeItems.forEach((item) => {
          const resumeNameText = this._getResumeItemName(item);
          const resumeName = resumeNameText.toLowerCase();
          if (!resumeName) return;

          let score = 0;
          const reasons = [];
          if (
            libName &&
            (libName.includes(resumeName) || resumeName.includes(libName))
          ) {
            score += 6;
            reasons.push(`简历库「${libraryResume.name}」`);
          }
          libKeywords.forEach((kw) => {
            if (kw && resumeName.includes(kw)) {
              score += 3;
              reasons.push(kw);
            }
          });
          jobTokens.forEach((token) => {
            if (token.length >= 2 && resumeName.includes(token)) {
              score += 2;
              reasons.push(token);
            }
          });
          twoCharKeywords.forEach((keyword) => {
            if (
              /^[\u4e00-\u9fa5]{2}$/.test(keyword) &&
              resumeName.includes(keyword)
            ) {
              score += 1;
              reasons.push(keyword);
            }
          });

          if (score > bestScore) {
            bestScore = score;
            bestItem = item;
            bestReason = Array.from(new Set(reasons)).slice(0, 3).join("、");
          }
        });

        if (bestItem) {
          Core.log(`智能匹配: "${this._getResumeItemName(bestItem)}" 依据: ${bestReason || "岗位关键词"}`);
          return bestItem;
        }

        return null;
      } catch (error) {
        Core.log(`简历匹配出错: ${error.message}`);
        return null;
      }
    }

    static async sendResume() {
      try {
        const resumeBtn = await Core.waitForElement(() => {
          return Array.from(
            document.querySelectorAll("button, a, .toolbar-btn, [class*='toolbar'] [class*='btn'], [class*='operate'] button, [class*='action'] button")
          ).find((el) => {
            const text = (el.textContent || "").replace(/\s+/g, "").trim();
            return /^(发简历|发送简历|附件简历|发送附件简历|投简历)$/.test(text);
          });
        }, 3000);

        if (!resumeBtn) {
          Core.log("无法发送简历，未找到「发简历」按钮");
          return false;
        }

        let positionName = Core.getPositionName();
        if (!positionName) Core.log("未找到岗位名称元素");

        await Core.simulateClick(resumeBtn);
        await Core.smartDelay(800, "resume_load");

        const libraryMatch =
          typeof ResumeManager !== "undefined"
            ? ResumeManager.matchForJob(positionName || "")
            : null;
        if (libraryMatch) {
          Core.log(
            `简历库匹配: 岗位「${positionName || "未知"}」优先推荐「${libraryMatch.name}」`
          );
        }

        const resumeList = document.querySelector(
          "ul.resume-list, .resume-list, [class*='resume-list'], [class*='resume-select']"
        );
        if (resumeList) {
          const resumeItems = Array.from(
            resumeList.querySelectorAll("li, [class*='list-item'], [class*='item']")
          ).filter((el) => this._getResumeItemName(el));
          if (resumeItems.length > 0) {
            let selectedItem = null;
            if (positionName) {
              selectedItem = this._findMatchingResume(
                resumeItems,
                positionName,
                libraryMatch
              );
            }
            if (!selectedItem) {
              selectedItem = resumeItems[0];
              Core.log(`使用第一个简历: "${this._getResumeItemName(selectedItem)}"`);
            }
            await Core.simulateClick(selectedItem);
            await Core.smartDelay(400, "selection");
          }
        }

        const confirmBtn = await Core.waitForElement(() => {
          const modalRoot =
            resumeList?.closest(
              ".a-modal, .el-dialog, [role='dialog'], [class*='dialog'], [class*='modal']"
            ) || null;
          const collect = (root) =>
            Array.from(
              root.querySelectorAll("button, .a-button, [role='button'], [class*='btn']")
            ).filter((btn) => {
              if (btn === resumeBtn) return false;
              if (
                btn.closest(
                  ".btn-send, [class*='btn-send'], .chat-input, [class*='chat-input'], .chat-op, .chat-message"
                )
              ) {
                return false;
              }
              const style = window.getComputedStyle(btn);
              if (style.display === "none" || style.visibility === "hidden") {
                return false;
              }
              const text = (btn.textContent || "").replace(/\s+/g, "").trim();
              return /^(发送|发送简历|确定|确认|确认发送|投递|投递简历)$/.test(text);
            });
          if (modalRoot) {
            const inModal = collect(modalRoot);
            if (inModal.length) return inModal[0];
          }
          const all = collect(document);
          return all.length ? all[0] : null;
        }, 3000);

        if (confirmBtn) {
          await Core.simulateClick(confirmBtn);
          return true;
        }

        // 某些界面点击「发简历」后直接发送，无二次确认
        return !!resumeList;
      } catch (error) {
        Core.log(`发送简历出错: ${error.message}`);
        return false;
      }
    }

    static selectImageResume(positionName) {
      try {
        const positionNameLower = positionName.toLowerCase();

        if (state.settings.imageResumes.length === 1) {
          return state.settings.imageResumes[0];
        }

        const twoCharKeywords = Core.extractTwoCharKeywords(positionNameLower);

        for (const keyword of twoCharKeywords) {
          for (const resume of state.settings.imageResumes) {
            const resumeNameLower = resume.path.toLowerCase();

            if (resumeNameLower.includes(keyword)) {
              Core.log(`智能匹配: "${resume.path}" 依据: "${keyword}"`);
              return resume;
            }
          }
        }

        return state.settings.imageResumes[0];
      } catch (error) {
        Core.log(`选择图片简历出错: ${error.message}`);
        return state.settings.imageResumes[0] || null;
      }
    }

    static async sendImageResume() {
      try {
        if (
          !state.settings.useAutoSendImageResume ||
          !state.settings.imageResumes ||
          state.settings.imageResumes.length === 0
        ) {
          return false;
        }

        let positionName = Core.getPositionName();
        if (!positionName) {
          Core.log("未找到岗位名称元素");
        }

        const selectedResume = this.selectImageResume(positionName);

        if (!selectedResume || !selectedResume.data) {
          Core.log("没有可发送的图片简历数据");
          return false;
        }

        const imageSendBtn = await Core.waitForElement(
          '.toolbar-btn-content.icon.btn-sendimg input[type="file"]'
        );
        if (!imageSendBtn) {
          Core.log("未找到图片发送按钮");
          return false;
        }

        const byteCharacters = atob(selectedResume.data.split(",")[1]);
        const byteNumbers = new Array(byteCharacters.length);
        for (let i = 0; i < byteCharacters.length; i++) {
          byteNumbers[i] = byteCharacters.charCodeAt(i);
        }
        const byteArray = new Uint8Array(byteNumbers);
        const blob = new Blob([byteArray], { type: "image/jpeg" });

        const file = new File([blob], selectedResume.path, {
          type: "image/jpeg",
          lastModified: new Date().getTime(),
        });

        const dataTransfer = new DataTransfer();
        dataTransfer.items.add(file);

        imageSendBtn.files = dataTransfer.files;

        const event = new Event("change", { bubbles: true });
        imageSendBtn.dispatchEvent(event);
        return true;
      } catch (error) {
        Core.log(`发送图片出错: ${error.message}`);
        return false;
      }
    }
  }

  // ==================== 智联招聘站点适配层 ====================
  function zlIsChatPage() {
    try {
      const host = location.hostname || "";
      const path = location.pathname || "";
      return host.startsWith("i.") || /\/(im|chat|message)(\/|$)/i.test(path);
    } catch (e) {
      return false;
    }
  }

  function zlGetChatContainer() {
    const selectors = [
      ".chat-message .im-list",
      ".im-list",
      ".message-list",
      "[class*='message-list']",
      "[class*='chat-message'] [class*='list']",
      "[class*='chat-content']",
      "[class*='chat-record']",
      "[class*='msg-list']",
      "[class*='chat-body']",
    ];
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el) return el;
    }
    return null;
  }

  function zlIsFriendMessage(el) {
    if (!el) return false;
    const cls = String(el.className || "").toLowerCase();
    if (/item-friend|friend|other|receive|left|incoming|from-hr|hr-msg/.test(cls)) return true;
    if (/item-myself|myself|self|mine|right|send|outgoing|my-msg/.test(cls)) return false;
    let html = "";
    try { html = (el.outerHTML || "").slice(0, 500).toLowerCase(); } catch (e) { html = ""; }
    if (/item-friend|friend|receive|incoming|from-hr|msg-left/.test(html)) return true;
    return false;
  }

  function zlIsSelfMessage(el) {
    if (!el) return false;
    const cls = String(el.className || "").toLowerCase();
    if (/item-myself|myself|self|mine|right|send|outgoing|my-msg/.test(cls)) return true;
    if (zlIsFriendMessage(el)) return false;
    let html = "";
    try { html = (el.outerHTML || "").slice(0, 500).toLowerCase(); } catch (e) { html = ""; }
    return /item-myself|myself|self|mine|send|outgoing|my-msg/.test(html) && !/friend|receive|incoming/.test(html);
  }

  function zlGetChatMessageNodes() {
    const container = zlGetChatContainer();
    if (!container) return [];
    let nodes = Array.from(
      container.querySelectorAll(
        "li.message-item, .message-item, [class*='message-item'], [class*='msg-item']"
      )
    );
    if (!nodes.length) {
      nodes = Array.from(container.querySelectorAll("li")).filter((el) =>
        (el.textContent || "").trim()
      );
    }
    return nodes;
  }

  function zlExtractText(el) {
    if (!el) return "";
    const selectors = [
      ".text",
      ".msg-content",
      ".message-content",
      "[class*='msg-content']",
      "[class*='message-content']",
      "[class*='content']",
      "[class*='text']",
      "p",
    ];
    let target = null;
    for (const sel of selectors) {
      const candidate = el.querySelector(sel);
      if (candidate && (candidate.textContent || "").trim()) {
        target = candidate;
        break;
      }
    }
    if (!target) target = el;
    try {
      const clone = target.cloneNode(true);
      clone
        .querySelectorAll(
          "svg, img, .time, .status, .msg-status, .message-status, [class*='status'], [class*='time']"
        )
        .forEach((node) => node.remove());
      return String(clone.textContent || "")
        .replace(/[\u200B-\u200D\uFEFF]/g, "")
        .replace(/\s+/g, " ")
        .trim();
    } catch (e) {
      return String(target.textContent || "").replace(/\s+/g, " ").trim();
    }
  }

  const ZhaopinSite = {
    isChatPage() {
      return zlIsChatPage();
    },
    getState() {
      try {
        return window.__INITIAL_STATE__ || null;
      } catch (e) {
        return null;
      }
    },
    getStateJobs() {
      const s = this.getState();
      if (s && Array.isArray(s.positionList)) return s.positionList;
      return [];
    },
    getCards() {
      const all = Array.from(
        document.querySelectorAll(".job-list-panel .job-card, .job-card")
      );
      return all.filter((el) => {
        const parent = el.parentElement;
        return !(parent && parent.closest && parent.closest(".job-card"));
      });
    },
    getListScrollContainer() {
      const candidates = [
        ".jobs-list-scroll",
        ".job-list-panel",
        ".job-list-content",
        ".job-list-wrapper",
        ".job-list-box",
        "[class*='job-list']",
        "[class*='position-list']",
      ];
      for (const selector of candidates) {
        const nodes = Array.from(document.querySelectorAll(selector));
        for (const el of nodes) {
          if (el.closest && el.closest("#boss-pro-panel")) continue;
          if (el.scrollHeight > el.clientHeight + 20) {
            let style;
            try {
              style = window.getComputedStyle(el);
            } catch (e) {
              style = null;
            }
            if (!style || /(auto|scroll|overlay)/.test(style.overflowY || "")) {
              return el;
            }
          }
        }
      }
      const firstCard = this.getCards()[0];
      let parent = firstCard ? firstCard.parentElement : null;
      while (parent && parent !== document.body) {
        if (parent.closest && parent.closest("#boss-pro-panel")) {
          parent = parent.parentElement;
          continue;
        }
        if (parent.scrollHeight > parent.clientHeight + 20) {
          try {
            const style = window.getComputedStyle(parent);
            if (/(auto|scroll|overlay)/.test(style.overflowY || "")) {
              return parent;
            }
          } catch (e) {
            // 忽略
          }
        }
        parent = parent.parentElement;
      }
      return null;
    },

    findLoadMoreButton() {
      const exactRe = /^(加载更多|查看更多|点击加载更多|继续加载|加载更多职位|更多职位|下一页)$/;
      const selectors = [
        "button",
        "a",
        "[role='button']",
        "[class*='load-more']",
        "[class*='loadmore']",
        "[class*='loadMore']",
        "[class*='more-btn']",
      ];
      for (const selector of selectors) {
        const nodes = Array.from(document.querySelectorAll(selector));
        for (const el of nodes) {
          if (el.closest && el.closest("#boss-pro-panel")) continue;
          if (el.disabled || el.getAttribute("aria-disabled") === "true") continue;
          const text = (el.textContent || "").replace(/\s+/g, "").trim();
          if (!text || text.length > 12) continue;
          if (!exactRe.test(text) && !/加载更多|查看更多/.test(text)) continue;
          try {
            const rect = el.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) continue;
            const style = window.getComputedStyle(el);
            if (style.display === "none" || style.visibility === "hidden") continue;
          } catch (e) {
            // 忽略
          }
          return el;
        }
      }
      return null;
    },

    scrollListToBottom() {
      const container = this.getListScrollContainer();
      if (container) {
        try {
          container.scrollTop = container.scrollHeight;
          container.dispatchEvent(new Event("scroll", { bubbles: true }));
        } catch (e) {
          // 忽略
        }
      }
      try {
        window.scrollTo({
          top: document.documentElement.scrollHeight,
          behavior: "smooth",
        });
      } catch (e) {
        // 忽略
      }
      const cards = this.getCards();
      const last = cards[cards.length - 1];
      if (last && last.scrollIntoView) {
        try {
          last.scrollIntoView({ block: "end" });
        } catch (e) {
          // 忽略
        }
      }
      return container;
    },

    async loadMoreJobs() {
      const before = this.getCards().length;
      const button = this.findLoadMoreButton();
      if (button) {
        try {
          button.click();
        } catch (e) {
          // 忽略
        }
        await Core.delay(1600);
        if (this.getCards().length > before) return true;
      }
      let container = this.scrollListToBottom();
      await Core.delay(1600);
      if (this.getCards().length > before) return true;

      // 列表触底后可能不再响应滚动，回到顶部再回到底部重新触发懒加载
      if (container) {
        try {
          container.scrollTop = 0;
          container.dispatchEvent(new Event("scroll", { bubbles: true }));
        } catch (e) {
          // 忽略
        }
      }
      try {
        window.scrollTo({ top: 0, behavior: "auto" });
      } catch (e) {
        // 忽略
      }
      await Core.delay(700);
      container = this.scrollListToBottom();
      await Core.delay(2000);
      return this.getCards().length > before;
    },

    getCardMeta(card, index = 0) {
      const jobs = this.getStateJobs();
      const cards = this.getCards();
      const title = (
        card.querySelector(".job-card__name")?.textContent ||
        card.querySelector(".job-card__title-main .vue-clamp__text")?.textContent ||
        card.querySelector(".job-card__title-main [aria-label]")?.getAttribute("aria-label") ||
        card.querySelector("[aria-label]")?.getAttribute("aria-label") ||
        ""
      ).replace(/\s+/g, " ").trim();
      const company = (
        card.querySelector(".job-card__company-name")?.textContent ||
        card.querySelector(".job-card__company-name")?.getAttribute("title") ||
        card.querySelector("[class*='company-name']")?.textContent ||
        ""
      ).replace(/\s+/g, " ").trim();
      const locationText = (
        card.querySelector(".job-card__location span")?.getAttribute("title") ||
        card.querySelector(".job-card__location span")?.textContent ||
        card.querySelector(".job-card__location")?.textContent ||
        ""
      ).replace(/\s+/g, " ").trim();
      const tags = Array.from(
        card.querySelectorAll(
          ".job-card__skill-tag, .job-card__tags span, .job-card__tag, .job-card__welfare span"
        )
      )
        .map((el) => (el.textContent || "").trim())
        .filter((text) => text && text.length <= 24);

      let data = null;
      if (jobs.length) {
        if (jobs.length === cards.length) data = jobs[index] || null;
        if (!data || (title && data.name && data.name !== title)) {
          data =
            jobs.find(
              (j) =>
                title &&
                (j.name === title || j.positionName === title) &&
                (!company || !j.companyName || j.companyName === company)
            ) ||
            data ||
            jobs[index] ||
            null;
        }
      }
      data = data || {};
      const salary = String(
        data.salary60 ||
          data.salary ||
          card.querySelector(".job-card__salary")?.getAttribute("title") ||
          card.querySelector(".job-card__salary")?.textContent ||
          ""
      ).replace(/\s+/g, " ").trim();
      const url =
        data.positionUrl ||
        data.positionURL ||
        card.querySelector("a[href*='/jobdetail/']")?.href ||
        "";
      const jobId =
        data.number ||
        data.positionNumber ||
        (url.match(/jobdetail\/([^.?]+)\.htm/) || [])[1] ||
        "";
      const location = composeLocation({
        explicit: locationText,
        city: data.workCity || data.cityName || data.city || data.workCityName || "",
        area:
          data.cityDistrict ||
          data.areaDistrict ||
          data.districtName ||
          data.district ||
          "",
        business: data.streetName || data.businessDistrict || "",
        fallback: (card.textContent || "").trim(),
      }) || locationText;
      const finalLocation = location;
      const rawActiveText = String(
        data.activeTimeDesc ||
          data.hrActiveTimeDesc ||
          data.activeDesc ||
          data.activeTime ||
          data.hrActiveTime ||
          ""
      ).trim();
      const online =
        data.bossOnline === true ||
        data.hrOnline === true ||
        data.online === true ||
        (rawActiveText.includes("在线") && !rawActiveText.includes("不在线"));
      const activeText = online ? "在线" : rawActiveText;
      return {
        jobId: String(jobId || ""),
        title: title || data.name || data.positionName || "",
        company: company || data.companyName || "",
        location: finalLocation,
        salary,
        tags: Array.from(new Set(tags)),
        activeText,
        online,
        url,
        description: data.jobDescription || "",
        publishTime: data.publishTime || "",
        data,
      };
    },
  };

  // ==================== 配置互通 / 数据工具 / 诊断与帮助（与 Android 模块对齐） ====================
  const BACKUP_SCHEMA_VERSION = 1;
  const BACKUP_LOCAL_KEYS = [
    "aiProvider", "aiBaseUrl", "aiModel", "aiTemperature", "aiMaxTokens", "aiRole",
    "autoReply", "dynamicGreeting", "autoResumeOnMention", "useAutoSendResume",
    "useAutoSendImageResume", "imageResumeData", "imageResumes", "communicationMode",
    "desktopNotify", "autoTakeoverOnKeyMessage", "recruiterActivityStatus",
    "excludeHeadhunters", "dedupeCompanies", "humanizeMode", "officialExperience",
    "officialEducation", "dailyApplyLimit", "randomDelayEnabled", "randomDelayMin",
    "randomDelayMax", "activeHours", "dailyStartTime", "deliveryWeekdays",
    "autoShutdownEnabled", "autoShutdownDelaySec", "shutdownHelperToken",
    "autoFollowUpEnabled", "followUpDays", "followUpMessage", "followUpMaxPerDay",
    "clickDelay", "jobFilterPreferences",
    "greetingsList", "theme", "useAiReply", "aiReplyCount", "lastAiDate",
    "processedHRs", "sentGreetingsHRs", "sentResumeHRs", "sentImageResumeHRs",
    "manualTakeoverHRs", "haitouQueueStateV1", "endedHRs", "appliedCompanies",
    "applyRecords", "resumeLibrary",
  ];

  function isWithinActiveHours(raw) {
    if (!isVipActive()) return true;
    const text = String(raw || "")
      .trim()
      .replace(/[~～]/g, "-")
      .replace(/\s+/g, "-");
    if (!text) return true;
    const parts = text.split("-").filter(Boolean);
    if (parts.length !== 2) return true;
    const start = parseInt(parts[0], 10);
    const end = parseInt(parts[1], 10);
    if (
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      start < 0 ||
      start > 23 ||
      end < 0 ||
      end > 24
    ) {
      return true;
    }
    if (start === end) return true;
    const hour = new Date().getHours();
    return start < end ? hour >= start && hour < end : hour >= start || hour < end;
  }

  function parseDailyStartTime(raw) {
    const text = String(raw || "")
      .trim()
      .replace(/：/g, ":");
    if (!text) return null;
    const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(text);
    if (!match) return null;
    return Number(match[1]) * 60 + Number(match[2]);
  }

  function formatDailyStartTime(minutes) {
    if (!Number.isFinite(minutes)) return "";
    const hour = Math.floor(minutes / 60) % 24;
    const minute = Math.floor(minutes) % 60;
    return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
  }

  function normalizeDeliveryWeekdays(raw) {
    let list = raw;
    if (typeof raw === "string") {
      try {
        list = JSON.parse(raw);
      } catch (e) {
        list = [];
      }
    }
    if (!Array.isArray(list)) return [];
    const days = [
      ...new Set(
        list
          .map((value) => parseInt(value, 10))
          .filter((value) => Number.isInteger(value) && value >= 1 && value <= 7)
      ),
    ].sort((a, b) => a - b);
    return days.length === 7 ? [] : days;
  }

  function isDeliveryWeekdayAllowed(raw) {
    const days = normalizeDeliveryWeekdays(raw);
    if (!days.length) return true;
    const jsDay = new Date().getDay();
    const day = jsDay === 0 ? 7 : jsDay;
    return days.includes(day);
  }

  function describeDeliveryWeekdays(raw) {
    const days = normalizeDeliveryWeekdays(raw);
    if (!days.length) return "每天";
    const names = ["", "周一", "周二", "周三", "周四", "周五", "周六", "周日"];
    return days.map((day) => names[day]).join("、");
  }

  function formatScheduledStartAt(ms) {
    const date = new Date(ms);
    const pad = (value) => String(value).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(
      date.getDate()
    )} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  function getDailyScheduleWait() {
    if (!isVipActive()) {
      return { waiting: false, reason: "", nextAt: 0, startMinutes: null };
    }
    const now = new Date();
    const startMinutes = parseDailyStartTime(settings.dailyStartTime);
    const days = normalizeDeliveryWeekdays(settings.deliveryWeekdays);
    const jsDay = now.getDay();
    const today = jsDay === 0 ? 7 : jsDay;
    const weekdayAllowed = !days.length || days.includes(today);
    const makeMoment = (dayOffset) => {
      const hour = startMinutes == null ? 0 : Math.floor(startMinutes / 60);
      const minute = startMinutes == null ? 0 : startMinutes % 60;
      return new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate() + dayOffset,
        hour,
        minute,
        0,
        0
      ).getTime();
    };
    if (!weekdayAllowed) {
      let delta = 1;
      while (delta <= 7 && !days.includes(((today - 1 + delta) % 7) + 1)) {
        delta++;
      }
      return {
        waiting: true,
        reason: "weekday",
        nextAt: makeMoment(delta),
        startMinutes,
      };
    }
    if (startMinutes == null) {
      return { waiting: false, reason: "", nextAt: 0, startMinutes: null };
    }
    const nowMinutes = now.getHours() * 60 + now.getMinutes();
    if (nowMinutes < startMinutes) {
      return {
        waiting: true,
        reason: "time",
        nextAt: makeMoment(0),
        startMinutes,
      };
    }
    return { waiting: false, reason: "", nextAt: 0, startMinutes };
  }

  const SHUTDOWN_HELPER_URL = "http://127.0.0.1:47821";

  function callShutdownHelper(path, payload = {}, timeout = 6000) {
    return new Promise((resolve, reject) => {
      const url = `${SHUTDOWN_HELPER_URL}${path}`;
      const data = JSON.stringify(payload || {});
      const headers = { "Content-Type": "application/json" };
      if (typeof GM_xmlhttpRequest === "function") {
        GM_xmlhttpRequest({
          method: "POST",
          url,
          headers,
          data,
          timeout,
          onload: (response) => {
            let json = null;
            try {
              json = JSON.parse(response.responseText || "{}");
            } catch (e) {
              json = null;
            }
            resolve({
              status: Number(response.status) || 0,
              data: json,
              text: response.responseText || "",
            });
          },
          onerror: (error) => {
            reject(
              new Error(
                (error && (error.error || error.message)) || "无法连接关机助手"
              )
            );
          },
          ontimeout: () => reject(new Error("关机助手请求超时")),
        });
        return;
      }
      fetch(url, {
        method: "POST",
        headers,
        body: data,
      })
        .then(async (response) => {
          const text = await response.text();
          let json = null;
          try {
            json = JSON.parse(text || "{}");
          } catch (e) {
            json = null;
          }
          resolve({
            status: response.status,
            data: json,
            text,
          });
        })
        .catch((error) => reject(new Error(error.message || "无法连接关机助手")));
    });
  }

  async function testShutdownHelperConnection(token) {
    const result = await callShutdownHelper("/ping", { token }, 5000);
    if (result.status !== 200 || !result.data || !result.data.ok) {
      throw new Error(
        (result.data && result.data.error) || `HTTP ${result.status}`
      );
    }
    return true;
  }

  async function maybeAutoShutdown(reason) {
    if (!isVipActive()) return false;
    if (!settings.autoShutdownEnabled) return false;
    if (typeof isChatRunContext === "function" && isChatRunContext()) return false;
    if (state.autoShutdownTriggered) return false;
    state.autoShutdownTriggered = true;
    const parsedDelay = parseInt(settings.autoShutdownDelaySec, 10);
    const delay = Math.min(
      3600,
      Math.max(0, Number.isFinite(parsedDelay) ? parsedDelay : 60)
    );
    const token = String(settings.shutdownHelperToken || "").trim();
    Core.log(`投递已完成（${reason}），准备执行自动关机...`);
    if (!token) {
      Core.log(
        "自动关机未执行：请先在「高级策略」填写关机助手令牌，并确保已运行 shutdown-helper.ps1"
      );
      NotifyCenter.notify(
        `${RiskControl.platformLabel()} 自动关机未执行`,
        "未配置关机助手令牌，请先在高级策略填写",
        { level: "high", type: "error", tag: "auto-shutdown", sound: true }
      );
      return false;
    }
    try {
      const result = await callShutdownHelper("/shutdown", { token, delay }, 8000);
      if (result.status !== 200 || !result.data || !result.data.ok) {
        throw new Error(
          (result.data && result.data.error) || `HTTP ${result.status}`
        );
      }
      const delayText = delay > 0 ? `将在 ${delay} 秒后关机` : "即将关机";
      Core.log(`自动关机指令已发送，${delayText}`);
      NotifyCenter.notify(
        `${RiskControl.platformLabel()} 自动关机`,
        `投递已完成，${delayText}`,
        { level: "critical", type: "info", tag: "auto-shutdown", sound: true }
      );
      return true;
    } catch (error) {
      Core.log(
        `自动关机失败：${(error && error.message) || "无法连接关机助手"}（请确认已在本机运行 shutdown-helper.ps1 且令牌一致）`
      );
      NotifyCenter.notify(
        `${RiskControl.platformLabel()} 自动关机失败`,
        "无法连接关机助手，请确认关机助手正在运行且令牌一致",
        { level: "high", type: "error", tag: "auto-shutdown-error", sound: true }
      );
      return false;
    }
  }

  function splitConfigList(value) {
    return String(value == null ? "" : value)
      .split(/[,，;；、|\n\r\t]+/)
      .map((item) => item.trim())
      .filter(Boolean);
  }

  function parseBackupNumber(value) {
    const text = String(value == null ? "" : value).trim();
    if (!text) return null;
    const n = Number(text);
    return Number.isFinite(n) ? n : null;
  }

  function userscriptPlatformKey() {
    return /BOSS/i.test(String(BRAND.name || BRAND.prefix || ""))
      ? "boss"
      : "zhilian";
  }

  const PROVIDER_TO_ANDROID = {
    qwen: "dashscope",
    kimi: "moonshot",
    spark: "xunfei",
    qianfan: "baidu",
  };
  const PROVIDER_FROM_ANDROID = {
    dashscope: "qwen",
    moonshot: "kimi",
    xunfei: "spark",
    baidu: "qianfan",
  };

  function providerToAndroid(provider) {
    const key = String(provider || "custom");
    return PROVIDER_TO_ANDROID[key] || key;
  }

  function providerFromAndroid(provider, fallback) {
    const raw = String(provider || "").trim();
    if (!raw) return fallback || "deepseek";
    const mapped = PROVIDER_FROM_ANDROID[raw] || raw;
    try {
      if (typeof AI_PROVIDERS !== "undefined" && AI_PROVIDERS[mapped]) {
        return mapped;
      }
    } catch (e) {
      // ignore
    }
    return fallback || "custom";
  }

  function experienceToAndroid(value) {
    const v = String(value || "").trim();
    if (!v || v === "不限") return "";
    if (v === "在校/应届") return "应届生";
    if (v === "1年以内") return "1年以内";
    return v;
  }

  function experienceFromAndroid(raw) {
    const parts = splitConfigList(raw);
    if (!parts.length) return "不限";
    const v = parts[0];
    if (v === "经验不限" || v === "无需经验" || v === "不限") return "不限";
    if (v.includes("应届") || v.includes("在校")) return "在校/应届";
    if (v === "1年以下" || v === "1年以内") return "1年以内";
    return v;
  }

  function educationToAndroid(value) {
    const v = String(value || "").trim();
    if (!v || v === "不限") return "";
    return v;
  }

  function educationFromAndroid(raw) {
    const parts = splitConfigList(raw);
    if (!parts.length) return "不限";
    const v = parts[0];
    if (v.includes("不限")) return "不限";
    if (v.includes("博士")) return "博士";
    if (v.includes("硕士")) return "硕士";
    if (v.includes("本科")) return "本科";
    if (v.includes("大专") || v.includes("专科")) return "大专";
    if (v.includes("高中") || v.includes("中专") || v.includes("初中")) return "高中";
    return "不限";
  }

  function getCurrentGreetingsList() {
    try {
      if (state.settings && Array.isArray(state.settings.greetingsList)) {
        return state.settings.greetingsList;
      }
      const stored = getStoredJSON("greetingsList", []);
      return Array.isArray(stored) ? stored : [];
    } catch (e) {
      return [];
    }
  }

  function greetingsToCustomText(list) {
    return (Array.isArray(list) ? list : [])
      .map((item) =>
        typeof item === "string" ? item : String((item && item.content) || "")
      )
      .map((text) => text.trim())
      .filter(Boolean)
      .join("\n---\n");
  }

  function customTextToGreetings(text) {
    return String(text || "")
      .split(/\r?\n\s*---\s*\r?\n/)
      .map((item) => item.trim())
      .filter(Boolean)
      .map((content, index) => ({ id: String(index + 1), content }));
  }

  function joinProfileList(value) {
    if (Array.isArray(value)) {
      return value
        .map((item) => String(item == null ? "" : item).trim())
        .filter(Boolean)
        .join("\n");
    }
    return String(value == null ? "" : value).trim();
  }

  function splitProfileList(value) {
    return String(value == null ? "" : value)
      .split(/[\n\r,，;；、|]+/)
      .map((item) => item.trim())
      .filter(Boolean);
  }

  function resumeToAndroid(resume, index) {
    const r = resume || {};
    const profile = r.profile || {};
    const rawText = String(r.text || r.rawText || "");
    const created =
      Date.parse(r.uploadedAt || r.createdAt || r.updatedAt || "") || Date.now();
    let numericId = Number(String(r.id || "").replace(/[^0-9]/g, ""));
    if (!Number.isFinite(numericId) || numericId <= 0) numericId = index + 1;
    return {
      id: numericId,
      name: String(r.name || r.fileName || "未命名简历"),
      fileName: String(r.name || r.fileName || ""),
      fileType: String(r.format || r.type || ""),
      rawText,
      coreSkills: joinProfileList(profile.skills || profile.coreSkills),
      workExperience: joinProfileList(profile.experience || profile.workExperience),
      education: joinProfileList(profile.education),
      summary: String(profile.summary || ""),
      targetJobKeywords: joinProfileList(
        profile.targetPositions || profile.targetJobKeywords
      ),
      isDefault: !!r.isDefault,
      createdAt: created,
      updatedAt: created,
    };
  }

  function androidResumeToUserscript(resume, index) {
    const r = resume || {};
    const rawText = String(r.rawText || r.text || "");
    const skills = splitProfileList(r.coreSkills);
    const experience = splitProfileList(r.workExperience);
    const education = splitProfileList(r.education);
    const targets = splitProfileList(r.targetJobKeywords);
    const createdAt = Number(r.createdAt) || Date.now();
    const name = String(r.name || r.fileName || `导入简历-${index + 1}`);
    return {
      id: `res_${createdAt}_${index}_${String(r.id || index)}`.replace(
        /[^A-Za-z0-9_]/g,
        "_"
      ),
      name,
      size: rawText.length,
      type: String(r.fileType || ""),
      format: String(r.fileType || name.split(".").pop() || "").toLowerCase(),
      text: rawText,
      uploadedAt: new Date(createdAt).toISOString(),
      isDefault: !!r.isDefault,
      profile: {
        skills,
        experience,
        education,
        targetPositions: targets,
        summary: String(r.summary || ""),
        highlights: [],
      },
      aiAnalyzed: !!(skills.length || experience.length || education.length),
    };
  }

  function androidRecordStatusToUserscript(status) {
    const map = {
      delivered: "applied",
      applied: "applied",
      send_resume: "applied",
      replied: "replied",
      interview: "interview",
      rejected: "rejected",
      declined: "declined",
    };
    return map[String(status || "").toLowerCase()] || "applied";
  }

  function userscriptRecordStatusToAndroid(status) {
    const map = {
      applied: "delivered",
      delivered: "delivered",
      replied: "replied",
      interview: "interview",
      rejected: "rejected",
      declined: "declined",
      send_resume: "send_resume",
    };
    return map[String(status || "").toLowerCase()] || "delivered";
  }

  function normalizeBackupCompany(name) {
    return String(name || "")
      .toLowerCase()
      .replace(/[\s（）()【】\[\]·•,，.。;；:：\-_/\\]/g, "")
      .replace(/(有限责任公司|股份有限公司|有限公司|集团有限公司|集团|公司)$/g, "");
  }

  const ConfigBackup = {
    SCHEMA_VERSION: BACKUP_SCHEMA_VERSION,

    currentFilterValue(elementKey, prefsKey, prefs) {
      const el = elements && elements[elementKey];
      if (el && typeof el.value === "string") return el.value;
      return prefs && typeof prefs[prefsKey] === "string" ? prefs[prefsKey] : "";
    },

    buildObject(includeApiKey = false) {
      const prefs = loadFilterPreferences();
      const include = this.currentFilterValue("includeInput", "include", prefs);
      const exclude = this.currentFilterValue("excludeInput", "exclude", prefs);
      const detailExclude = this.currentFilterValue(
        "detailExcludeInput",
        "detailExclude",
        prefs
      );
      const companyInclude = this.currentFilterValue(
        "companyIncludeInput",
        "companyInclude",
        prefs
      );
      const companyExclude = this.currentFilterValue(
        "companyExcludeInput",
        "companyExclude",
        prefs
      );
      const tagInclude = this.currentFilterValue(
        "tagIncludeInput",
        "tagInclude",
        prefs
      );
      const tagExclude = this.currentFilterValue(
        "tagExcludeInput",
        "tagExclude",
        prefs
      );
      const location = this.currentFilterValue("locationInput", "location", prefs);
      const salaryMin = this.currentFilterValue(
        "salaryMinInput",
        "salaryMin",
        prefs
      );
      const salaryMax = this.currentFilterValue(
        "salaryMaxInput",
        "salaryMax",
        prefs
      );
      const locationOrder =
        elements && elements.locationOrderInput
          ? !!elements.locationOrderInput.checked
          : prefs.locationOrder !== false;
      const resumeEnabled =
        elements && elements.resumeEnabledInput
          ? !!elements.resumeEnabledInput.checked
          : prefs.resume !== false;
      const onlineFirst =
        elements && elements.onlineFirstInput
          ? !!elements.onlineFirstInput.checked
          : prefs.onlineFirst !== false;
      const matchSort =
        elements && elements.matchSortInput
          ? !!elements.matchSortInput.checked
          : prefs.matchSort !== false;

      const recruiter = Array.isArray(settings.recruiterActivityStatus)
        ? settings.recruiterActivityStatus.filter((item) => item && item !== "不限")
        : [];
      const delayMinMs = settings.randomDelayEnabled
        ? Math.max(0, Math.round((Number(settings.randomDelayMin) || 0) * 1000))
        : 0;
      const delayMaxMs = settings.randomDelayEnabled
        ? Math.max(0, Math.round((Number(settings.randomDelayMax) || 0) * 1000))
        : 0;
      const greetings = getCurrentGreetingsList();
      const customGreeting = greetingsToCustomText(greetings);
      const manualTakeover =
        (() => {
          try {
            return localStorage.getItem("manualTakeoverHRs") || "{}";
          } catch (e) {
            return "{}";
          }
        })();

      const config = {
        include_keywords: include,
        exclude_keywords: exclude,
        detail_include_keywords: "",
        detail_exclude_keywords: detailExclude,
        target_regions: location,
        min_salary: salaryMin,
        max_salary: salaryMax,
        max_daily: String(settings.dailyApplyLimit == null ? 0 : settings.dailyApplyLimit),
        recruiter_status: recruiter.join(","),
        min_delay_ms: String(delayMinMs),
        max_delay_ms: String(delayMaxMs),
        active_hours: String(settings.activeHours || ""),
        daily_start_time: (() => {
          const parsed = parseDailyStartTime(settings.dailyStartTime);
          return parsed == null ? "" : formatDailyStartTime(parsed);
        })(),
        delivery_weekdays: normalizeDeliveryWeekdays(
          settings.deliveryWeekdays
        ).join(","),
        long_pause_enabled: settings.humanizeMode !== false,
        experience_filters: experienceToAndroid(settings.officialExperience),
        education_filters: educationToAndroid(settings.officialEducation),
        dedupe_company: !!settings.dedupeCompanies,
        fast_mode: false,
        direct_apply: false,
        custom_greeting: customGreeting,
        network_probe: false,
        auto_back_after_greet: true,
        company_include_keywords: companyInclude,
        company_exclude_keywords: companyExclude,
        tag_include_keywords: tagInclude,
        tag_exclude_keywords: tagExclude,
        location_order_enabled: locationOrder,
        hr_online_first: onlineFirst,
        match_sort_enabled: matchSort,
        breakpoint_resume_enabled: resumeEnabled,
        auto_takeover_on_key_message: settings.autoTakeoverOnKeyMessage !== false,
        desktop_notify: settings.desktopNotify !== false,
        manual_takeover_hrs: manualTakeover,
      };

      const ai = (settings && settings.ai) || {};
      const aiOut = {
        provider: providerToAndroid(ai.provider),
        baseUrl: String(ai.baseUrl || ""),
        model: String(ai.model || ""),
        chatEnabled: true,
        autoReply: !!settings.autoReply,
        autoSendResume: !!(settings.useAutoSendResume || settings.autoResumeOnMention),
        localReject: true,
        judgeReject: true,
        apiKeyIncluded: !!(includeApiKey && ai.apiKey),
        temperature: ai.temperature == null ? "" : String(ai.temperature),
        maxTokens: ai.maxTokens || 512,
        role: String(ai.role || ""),
        autoResumeOnMention: !!settings.autoResumeOnMention,
        autoSendResumeEnabled: !!settings.useAutoSendResume,
      };
      if (includeApiKey && ai.apiKey) aiOut.apiKey = String(ai.apiKey);

      const resumeLibrary = Array.isArray(state.resumeLibrary)
        ? state.resumeLibrary
        : getStoredJSON("resumeLibrary", []);
      const resumes = resumeLibrary.map((item, index) =>
        resumeToAndroid(item, index)
      );
      const applyRecords = getStoredJSON("applyRecords", []);
      const records = Array.isArray(applyRecords) ? applyRecords : [];
      const deliveryRecords = records.map((record, index) => {
        const r = record || {};
        const timestamp =
          Date.parse(r.appliedAt || r.createdAt || r.lastContactAt || "") ||
          Date.now();
        const judgment = r.lastJudgment || {};
        return {
          id: index + 1,
          jobKey: r.jobId ? `job:${r.jobId}` : `${r.company || ""}|${r.title || ""}`,
          jobTitle: String(r.title || ""),
          companyName: String(r.company || ""),
          salary: String(r.salary || ""),
          region: String(r.location || ""),
          timestamp,
          status: userscriptRecordStatusToAndroid(r.status),
          note: String(
            judgment.reason || r.rejectReason || r.declineReason || ""
          ),
          resumeName: r.resumeSent ? String(r.resumeName || "") : "",
          friendId: String(r.hrKey || ""),
          jobId: String(r.jobId || ""),
          statusUpdatedAt:
            Date.parse(judgment.at || r.lastContactAt || r.repliedAt || "") ||
            timestamp,
        };
      });
      const appliedMap = getStoredJSON("appliedCompanies", {});
      const deliveredJobs = Object.values(
        appliedMap && typeof appliedMap === "object" && !Array.isArray(appliedMap)
          ? appliedMap
          : {}
      ).map((item) => {
        const v = item || {};
        return {
          jobKey: `${v.company || ""}|${v.jobTitle || ""}`,
          jobTitle: String(v.jobTitle || ""),
          companyName: String(v.company || ""),
          salary: "",
          region: "",
          timestamp: Date.parse(v.appliedAt || "") || Date.now(),
        };
      });
      const blackCompanies = splitConfigList(companyExclude);

      const snapshot = {};
      BACKUP_LOCAL_KEYS.forEach((key) => {
        try {
          const value = localStorage.getItem(key);
          if (value !== null) snapshot[key] = value;
        } catch (e) {
          // ignore
        }
      });
      if (includeApiKey) {
        try {
          const keyValue = localStorage.getItem("aiApiKey");
          if (keyValue !== null) snapshot.aiApiKey = keyValue;
        } catch (e) {
          // ignore
        }
      } else {
        delete snapshot.aiApiKey;
      }

      const now = Date.now();
      return {
        schema: BACKUP_SCHEMA_VERSION,
        app: BRAND.name || "VAH 求职助手",
        package: `vah.userscript.${userscriptPlatformKey()}`,
        exportedAt: now,
        exportedAtText: new Date(now).toLocaleString(),
        config,
        ai: aiOut,
        database: {
          resumes,
          delivery_records: deliveryRecords,
          delivered_jobs: deliveredJobs,
          black_companies: blackCompanies,
        },
        userscript: {
          version: BRAND.version || "",
          platform: userscriptPlatformKey(),
          localStorage: snapshot,
        },
      };
    },

    summaryOf(root) {
      const db = (root && root.database) || {};
      const ai = (root && root.ai) || {};
      const userscriptBlock = (root && root.userscript) || {};
      const count = (v) => (Array.isArray(v) ? v.length : 0);
      return {
        app: String((root && root.app) || "未知应用"),
        exportedAt: Number((root && root.exportedAt) || 0),
        includesApiKey:
          ai.apiKeyIncluded === true ||
          typeof ai.apiKey === "string" && ai.apiKey.trim().length > 0,
        resumeCount: count(db.resumes),
        recordCount: count(db.delivery_records),
        blackCount: count(db.black_companies),
        deliveredCount: count(db.delivered_jobs),
        logCount: count(db.delivery_logs),
        profileCount: count(db.config_profiles),
        chatCount: count(db.chat_messages),
        version: String(userscriptBlock.version || ""),
        hasUserscriptState: !!(userscriptBlock.localStorage &&
          typeof userscriptBlock.localStorage === "object"),
      };
    },

    validateRoot(root) {
      if (!root || typeof root !== "object" || Array.isArray(root)) {
        throw new Error("备份文件不是有效的 JSON 对象");
      }
      const schema = Number(root.schema || 0);
      if (!Number.isFinite(schema) || schema <= 0) {
        throw new Error("备份文件缺少版本信息");
      }
      if (schema > BACKUP_SCHEMA_VERSION) {
        throw new Error("备份文件版本过新，请升级脚本后再导入");
      }
      if (!root.config && !root.ai && !root.database && !root.userscript) {
        throw new Error("备份文件不包含可恢复的配置或数据");
      }
      return root;
    },

    applyNativeStorage(snapshot) {
      if (!snapshot || typeof snapshot !== "object") return;
      const allowed = new Set(BACKUP_LOCAL_KEYS);
      allowed.add("aiApiKey");
      Object.keys(snapshot).forEach((key) => {
        if (!allowed.has(key)) return;
        try {
          localStorage.setItem(key, String(snapshot[key]));
        } catch (e) {
          // ignore
        }
      });
      // 同步图片简历与部分状态到内存对象，避免 saveSettings 覆盖刚导入的数据
      try {
        const imageResumes = getStoredJSON("imageResumes", []);
        if (Array.isArray(imageResumes)) {
          settings.imageResumes = imageResumes;
          if (state.settings) state.settings.imageResumes = imageResumes;
        }
        const imageData = localStorage.getItem("imageResumeData");
        if (imageData) {
          settings.imageResumeData = imageData;
          if (state.settings) state.settings.imageResumeData = imageData;
        }
        const greetings = getStoredJSON("greetingsList", []);
        if (Array.isArray(greetings) && greetings.length && state.settings) {
          state.settings.greetingsList = greetings;
        }
        if (snapshot.activeHours !== undefined) {
          settings.activeHours = String(snapshot.activeHours || "");
        }
        if (snapshot.dailyStartTime !== undefined) {
          const parsedDailyStart = parseDailyStartTime(snapshot.dailyStartTime);
          settings.dailyStartTime =
            parsedDailyStart == null ? "" : formatDailyStartTime(parsedDailyStart);
        } else if (snapshot.scheduledStartAt !== undefined) {
          const legacy = /[T ](\d{2}):(\d{2})/.exec(
            String(snapshot.scheduledStartAt || "")
          );
          settings.dailyStartTime = legacy ? `${legacy[1]}:${legacy[2]}` : "";
        }
        if (snapshot.deliveryWeekdays !== undefined) {
          settings.deliveryWeekdays = normalizeDeliveryWeekdays(
            snapshot.deliveryWeekdays
          );
        }
        if (snapshot.autoShutdownEnabled !== undefined) {
          settings.autoShutdownEnabled =
            String(snapshot.autoShutdownEnabled) === "true";
        }
        if (snapshot.autoShutdownDelaySec !== undefined) {
          const delay = parseInt(snapshot.autoShutdownDelaySec, 10);
          settings.autoShutdownDelaySec =
            Number.isFinite(delay) && delay >= 0 && delay <= 3600 ? delay : 60;
        }
        if (snapshot.shutdownHelperToken !== undefined) {
          settings.shutdownHelperToken = String(snapshot.shutdownHelperToken || "");
        }
        if (snapshot.autoFollowUpEnabled !== undefined) {
          settings.autoFollowUpEnabled = String(snapshot.autoFollowUpEnabled) !== "false";
        }
        if (snapshot.followUpDays !== undefined) {
          const days = parseInt(snapshot.followUpDays, 10);
          settings.followUpDays = Number.isFinite(days) && days >= 1 && days <= 30 ? days : 3;
        }
        if (snapshot.followUpMessage !== undefined) {
          settings.followUpMessage = String(snapshot.followUpMessage || "");
        }
        if (snapshot.followUpMaxPerDay !== undefined) {
          const max = parseInt(snapshot.followUpMaxPerDay, 10);
          settings.followUpMaxPerDay = Number.isFinite(max) && max >= 0 && max <= 200 ? max : 20;
        }
      } catch (e) {
        // ignore
      }
    },

    importObject(root) {
      this.validateRoot(root);
      const summary = this.summaryOf(root);
      const userscriptBlock =
        root.userscript && typeof root.userscript === "object"
          ? root.userscript
          : null;
      if (userscriptBlock && userscriptBlock.localStorage) {
        this.applyNativeStorage(userscriptBlock.localStorage);
      }

      const config =
        root.config && typeof root.config === "object" ? root.config : null;
      const db =
        root.database && typeof root.database === "object"
          ? root.database
          : null;
      const prefs = loadFilterPreferences();
      let prefsChanged = false;
      const setPrefStr = (key, value) => {
        prefs[key] = String(value == null ? "" : value);
        prefsChanged = true;
      };

      if (config) {
        if (config.include_keywords !== undefined)
          setPrefStr("include", config.include_keywords);
        if (config.exclude_keywords !== undefined)
          setPrefStr("exclude", config.exclude_keywords);
        if (config.detail_exclude_keywords !== undefined)
          setPrefStr("detailExclude", config.detail_exclude_keywords);
        if (config.company_include_keywords !== undefined)
          setPrefStr("companyInclude", config.company_include_keywords);
        if (config.company_exclude_keywords !== undefined)
          setPrefStr("companyExclude", config.company_exclude_keywords);
        if (config.tag_include_keywords !== undefined)
          setPrefStr("tagInclude", config.tag_include_keywords);
        if (config.tag_exclude_keywords !== undefined)
          setPrefStr("tagExclude", config.tag_exclude_keywords);
        if (config.target_regions !== undefined)
          setPrefStr("location", config.target_regions);
        if (config.min_salary !== undefined)
          setPrefStr("salaryMin", config.min_salary);
        if (config.max_salary !== undefined)
          setPrefStr("salaryMax", config.max_salary);
        if (config.location_order_enabled !== undefined) {
          prefs.locationOrder = config.location_order_enabled !== false;
          prefsChanged = true;
        }
        if (config.breakpoint_resume_enabled !== undefined) {
          prefs.resume = config.breakpoint_resume_enabled !== false;
          prefsChanged = true;
        }
        if (config.hr_online_first !== undefined) {
          prefs.onlineFirst = config.hr_online_first !== false;
          prefsChanged = true;
        }
        if (config.match_sort_enabled !== undefined) {
          prefs.matchSort = config.match_sort_enabled !== false;
          prefsChanged = true;
        }
      }
      if (db && Array.isArray(db.black_companies)) {
        const existing = splitConfigList(prefs.companyExclude || "");
        const merged = Array.from(
          new Set(
            existing.concat(
              db.black_companies.map((item) => String(item || "").trim())
            )
          )
        ).filter(Boolean);
        prefs.companyExclude = merged.join(", ");
        prefsChanged = true;
      }

      if (prefsChanged) {
        try {
          localStorage.setItem(
            "jobFilterPreferences",
            JSON.stringify(Object.assign({}, prefs))
          );
        } catch (e) {
          // ignore
        }
        const setInput = (key, value) => {
          const el = elements && elements[key];
          if (el) el.value = value;
        };
        setInput("includeInput", prefs.include || "");
        setInput("excludeInput", prefs.exclude || "");
        setInput("detailExcludeInput", prefs.detailExclude || "");
        setInput("companyIncludeInput", prefs.companyInclude || "");
        setInput("companyExcludeInput", prefs.companyExclude || "");
        setInput("tagIncludeInput", prefs.tagInclude || "");
        setInput("tagExcludeInput", prefs.tagExclude || "");
        setInput("locationInput", prefs.location || "");
        setInput("salaryMinInput", prefs.salaryMin || "");
        setInput("salaryMaxInput", prefs.salaryMax || "");
        const setChecked = (key, value) => {
          const el = elements && elements[key];
          if (el) el.checked = !!value;
        };
        setChecked("locationOrderInput", prefs.locationOrder !== false);
        setChecked("resumeEnabledInput", prefs.resume !== false);
        setChecked("onlineFirstInput", prefs.onlineFirst !== false);
        setChecked("matchSortInput", prefs.matchSort !== false);
        state.includeKeywords = splitKeywords(prefs.include || "");
        state.excludeKeywords = splitKeywords(prefs.exclude || "");
        state.detailExcludeKeywords = splitKeywords(prefs.detailExclude || "");
        state.companyIncludeKeywords = splitKeywords(prefs.companyInclude || "");
        state.companyExcludeKeywords = splitKeywords(prefs.companyExclude || "");
        state.tagIncludeKeywords = splitKeywords(prefs.tagInclude || "");
        state.tagExcludeKeywords = splitKeywords(prefs.tagExclude || "");
        state.locationKeywords = splitKeywords(prefs.location || "");
        state.salaryMin = parseBackupNumber(prefs.salaryMin);
        state.salaryMax = parseBackupNumber(prefs.salaryMax);
        state.locationOrderEnabled = prefs.locationOrder !== false;
        state.resumeEnabled = prefs.resume !== false;
        state.onlineFirst = prefs.onlineFirst !== false;
        state.matchSortEnabled = prefs.matchSort !== false;
      }

      if (config) {
        if (config.max_daily !== undefined) {
          const n = parseInt(config.max_daily, 10);
          settings.dailyApplyLimit = Number.isFinite(n) && n > 0 ? n : 0;
        }
        if (
          config.min_delay_ms !== undefined ||
          config.max_delay_ms !== undefined
        ) {
          const minMs = parseBackupNumber(config.min_delay_ms);
          const maxMs = parseBackupNumber(config.max_delay_ms);
          if (minMs !== null && maxMs !== null) {
            if (minMs <= 0 && maxMs <= 0) {
              settings.randomDelayEnabled = false;
            } else {
              settings.randomDelayEnabled = true;
              settings.randomDelayMin = Math.max(0, minMs / 1000);
              settings.randomDelayMax = Math.max(0, maxMs / 1000);
            }
          }
        }
        if (config.recruiter_status !== undefined) {
          const statuses = splitConfigList(config.recruiter_status);
          settings.recruiterActivityStatus = statuses.length
            ? statuses
            : ["不限"];
        }
        if (config.experience_filters !== undefined) {
          settings.officialExperience = experienceFromAndroid(
            config.experience_filters
          );
        }
        if (config.education_filters !== undefined) {
          settings.officialEducation = educationFromAndroid(
            config.education_filters
          );
        }
        if (config.dedupe_company !== undefined) {
          settings.dedupeCompanies = !!config.dedupe_company;
        }
        if (config.auto_takeover_on_key_message !== undefined) {
          settings.autoTakeoverOnKeyMessage =
            config.auto_takeover_on_key_message !== false;
        }
        if (config.desktop_notify !== undefined) {
          settings.desktopNotify = config.desktop_notify !== false;
        }
        if (config.active_hours !== undefined) {
          settings.activeHours = String(config.active_hours || "");
        }
        if (config.daily_start_time !== undefined) {
          const parsedDailyStart = parseDailyStartTime(config.daily_start_time);
          settings.dailyStartTime =
            parsedDailyStart == null ? "" : formatDailyStartTime(parsedDailyStart);
        }
        if (config.delivery_weekdays !== undefined) {
          const rawDays = Array.isArray(config.delivery_weekdays)
            ? config.delivery_weekdays
            : splitConfigList(config.delivery_weekdays)
                .map((value) => parseInt(value, 10))
                .filter((value) => Number.isInteger(value));
          settings.deliveryWeekdays = normalizeDeliveryWeekdays(rawDays);
        }
        if (config.custom_greeting !== undefined) {
          const list = customTextToGreetings(config.custom_greeting);
          if (list.length) {
            if (state.settings) state.settings.greetingsList = list;
            try {
              localStorage.setItem("greetingsList", JSON.stringify(list));
            } catch (e) {
              // ignore
            }
          }
        }
        if (
          config.manual_takeover_hrs !== undefined &&
          !(userscriptBlock && userscriptBlock.localStorage &&
            userscriptBlock.localStorage.manualTakeoverHRs !== undefined)
        ) {
          try {
            const raw = String(config.manual_takeover_hrs || "").trim();
            if (raw && raw.startsWith("{")) {
              localStorage.setItem("manualTakeoverHRs", raw);
            }
          } catch (e) {
            // ignore
          }
        }
      }

      const aiIn =
        root.ai && typeof root.ai === "object" ? root.ai : null;
      if (aiIn) {
        if (aiIn.provider !== undefined) {
          settings.ai.provider = providerFromAndroid(
            aiIn.provider,
            settings.ai.provider
          );
        }
        if (aiIn.baseUrl !== undefined) {
          settings.ai.baseUrl = String(aiIn.baseUrl || "");
        }
        if (aiIn.model !== undefined) {
          settings.ai.model = String(aiIn.model || "");
        }
        if (typeof aiIn.apiKey === "string" && aiIn.apiKey.trim()) {
          settings.ai.apiKey = aiIn.apiKey.trim();
        }
        if (aiIn.temperature !== undefined) {
          settings.ai.temperature =
            aiIn.temperature === null ? "" : String(aiIn.temperature);
        }
        if (aiIn.maxTokens !== undefined) {
          const n = parseInt(aiIn.maxTokens, 10);
          if (Number.isFinite(n) && n >= 16) settings.ai.maxTokens = n;
        }
        if (aiIn.role !== undefined) {
          settings.ai.role = String(aiIn.role || "");
        }
        if (aiIn.autoReply !== undefined) {
          settings.autoReply = !!aiIn.autoReply;
        }
        if (aiIn.autoSendResumeEnabled !== undefined) {
          settings.useAutoSendResume = !!aiIn.autoSendResumeEnabled;
        } else if (aiIn.autoSendResume !== undefined) {
          settings.useAutoSendResume = !!aiIn.autoSendResume;
        }
        if (aiIn.autoResumeOnMention !== undefined) {
          settings.autoResumeOnMention = !!aiIn.autoResumeOnMention;
        } else if (aiIn.autoSendResume !== undefined) {
          settings.autoResumeOnMention = !!aiIn.autoSendResume;
        }
      }

      if (db) {
        if (Array.isArray(db.resumes)) {
          const converted = db.resumes
            .map((item, index) => androidResumeToUserscript(item, index))
            .slice(0, typeof MAX_RESUME_COUNT === "number" ? MAX_RESUME_COUNT : 8);
          if (converted.length && !converted.some((item) => item.isDefault)) {
            converted[0].isDefault = true;
          }
          state.resumeLibrary = converted;
          try {
            localStorage.setItem("resumeLibrary", JSON.stringify(converted));
          } catch (e) {
            // ignore
          }
        }
        if (Array.isArray(db.delivery_records)) {
          const nowBase = Date.now();
          const converted = db.delivery_records.map((item, index) => {
            const r = item || {};
            const status = androidRecordStatusToUserscript(r.status);
            const timestamp = Number(r.timestamp) || nowBase + index;
            const note = String(r.note || "");
            const record = {
              id: `rec_${nowBase}_${index}_${Math.random()
                .toString(36)
                .slice(2, 7)}`,
              jobId: String(r.jobId || ""),
              title: String(r.jobTitle || ""),
              company: String(r.companyName || ""),
              companyKey: normalizeBackupCompany(r.companyName || ""),
              location: String(r.region || ""),
              salary: String(r.salary || ""),
              hrName: "",
              hrKey: String(r.friendId || ""),
              status,
              source: "import",
              appliedAt: new Date(timestamp).toISOString(),
              createdAt: new Date(timestamp).toISOString(),
              times: 1,
              replyCount: ["replied", "interview", "rejected", "declined"].includes(
                status
              )
                ? 1
                : 0,
              resumeSent: String(r.status || "") === "send_resume" || !!r.resumeName,
              inviteInterview: String(r.status || "") === "interview",
            };
            if (note) {
              record.lastJudgment = {
                status,
                inviteInterview: record.inviteInterview,
                sendResume: false,
                reason: note,
                reply: "",
                at: new Date(Number(r.statusUpdatedAt) || timestamp).toISOString(),
              };
            }
            return record;
          });
          try {
            localStorage.setItem("applyRecords", JSON.stringify(converted));
          } catch (e) {
            // ignore
          }
        }
        if (Array.isArray(db.delivered_jobs)) {
          const appliedMap = {};
          db.delivered_jobs.forEach((item) => {
            const j = item || {};
            const company = String(j.companyName || "").trim();
            const key = normalizeBackupCompany(company);
            if (!key) return;
            appliedMap[key] = {
              company,
              jobTitle: String(j.jobTitle || "").trim(),
              appliedAt:
                new Date(Number(j.timestamp) || Date.now()).toISOString(),
            };
          });
          try {
            localStorage.setItem("appliedCompanies", JSON.stringify(appliedMap));
          } catch (e) {
            // ignore
          }
        }
      }

      // 同步内存状态与持久化
      try {
        if (state.settings) {
          state.settings.recruiterActivityStatus =
            settings.recruiterActivityStatus;
          state.settings.greetingsList = getCurrentGreetingsList();
          state.settings.desktopNotify = settings.desktopNotify !== false;
          state.settings.autoTakeoverOnKeyMessage =
            settings.autoTakeoverOnKeyMessage !== false;
          const imageResumes = getStoredJSON("imageResumes", []);
          if (Array.isArray(imageResumes)) {
            state.settings.imageResumes = imageResumes;
          }
          const imageData = localStorage.getItem("imageResumeData");
          state.settings.imageResumeData = imageData || null;
          const greetings = getStoredJSON("greetingsList", []);
          if (Array.isArray(greetings)) {
            state.settings.greetingsList = greetings;
          }
        }
        if (state.hrInteractions) {
          ["processedHRs", "sentGreetingsHRs", "sentResumeHRs", "sentImageResumeHRs"].forEach(
            (key) => {
              state.hrInteractions[key] = new Set(getStoredJSON(key, []));
            }
          );
        }
      } catch (e) {
        // ignore
      }
      try {
        saveSettings();
      } catch (e) {
        // ignore
      }
      try {
        if (typeof StatePersistence !== "undefined" && StatePersistence.saveState) {
          StatePersistence.saveState();
        }
      } catch (e) {
        // ignore
      }
      try {
        if (typeof TaskQueue !== "undefined" && TaskQueue.reload) {
          TaskQueue.reload();
        }
      } catch (e) {
        // ignore
      }
      try {
        if (typeof loadSettingsIntoUI === "function") loadSettingsIntoUI();
      } catch (e) {
        // ignore
      }
      try {
        if (typeof loadGreetings === "function") loadGreetings();
      } catch (e) {
        // ignore
      }
      try {
        if (typeof renderResumeLibrary === "function") renderResumeLibrary();
      } catch (e) {
        // ignore
      }
      try {
        if (typeof renderQueuePanel === "function") renderQueuePanel();
      } catch (e) {
        // ignore
      }
      try {
        if (typeof updateRunControlButton === "function") updateRunControlButton();
      } catch (e) {
        // ignore
      }
      try {
        if (typeof updateDailyApplyDisplay === "function")
          updateDailyApplyDisplay();
      } catch (e) {
        // ignore
      }
      try {
        if (typeof updateRunStatus === "function") updateRunStatus();
      } catch (e) {
        // ignore
      }
      try {
        if (typeof refreshDataToolsPanel === "function") refreshDataToolsPanel();
      } catch (e) {
        // ignore
      }
      return summary;
    },

    importText(text) {
      const raw = String(text || "").trim();
      if (!raw) throw new Error("备份文件为空");
      let root;
      try {
        root = JSON.parse(raw);
      } catch (e) {
        throw new Error("备份文件不是有效的 JSON");
      }
      return this.importObject(root);
    },

    exportAndDownload(includeApiKey = false) {
      const obj = this.buildObject(includeApiKey);
      const now = new Date();
      const pad = (value) => String(value).padStart(2, "0");
      const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(
        now.getDate()
      )}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
      const fileName = `${userscriptPlatformKey() === "boss" ? "BOSS" : "Zhilian"}_userscript_backup_${stamp}.json`;
      const content = JSON.stringify(obj, null, 2);
      downloadTextFile(fileName, content, "application/json;charset=utf-8");
      return { fileName, text: content, object: obj };
    },
  };

  function sanitizeDiagnosticText(text) {
    let out = String(text == null ? "" : text);
    out = out.replace(/Bearer\s+[A-Za-z0-9._-]{8,}/gi, "Bearer ***");
    out = out.replace(/(?:oc_sk_|sk-|ghp_)[A-Za-z0-9_-]{8,}/g, "***");
    out = out.replace(
      /(api[_-]?key|token|authorization)(\s*[=:]\s*)[^\s,;"']{8,}/gi,
      "$1$2***"
    );
    return out;
  }

  function getRecentLogLines(limit = 100) {
    try {
      const logPanel = elements.log || document.querySelector("#pro-log");
      if (!logPanel) return [];
      const items = Array.from(logPanel.querySelectorAll(".log-item") || []);
      let lines = items
        .map((el) =>
          el.dataset && el.dataset.rawText
            ? el.dataset.rawText
            : el.textContent || ""
        )
        .map((line) => String(line).trim())
        .filter(Boolean);
      if (!lines.length && logPanel.textContent) {
        lines = String(logPanel.textContent)
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean);
      }
      return lines.slice(-limit);
    } catch (e) {
      return [];
    }
  }

  function buildDiagnosticReport() {
    const now = new Date();
    const ai = (settings && settings.ai) || {};
    const logs = getRecentLogLines(100);
    const lines = [];
    lines.push(`【${BRAND.name} 诊断报告】`);
    lines.push(`生成时间：${now.toLocaleString()}`);
    lines.push(`脚本版本：v${BRAND.version || "-"}`);
    lines.push(
      `运行平台：${userscriptPlatformKey() === "boss" ? "BOSS 直聘" : "智联招聘"}`
    );
    lines.push(
      `页面地址：${sanitizeDiagnosticText(
        (typeof location !== "undefined" && location.href) || ""
      )}`
    );
    lines.push(
      `浏览器：${sanitizeDiagnosticText(
        (typeof navigator !== "undefined" && navigator.userAgent) || ""
      )}`
    );
    let notificationPermission = "unsupported";
    try {
      if (typeof Notification !== "undefined") {
        notificationPermission = Notification.permission || "default";
      }
    } catch (e) {
      // ignore
    }
    lines.push(
      `通知权限：${notificationPermission} · 桌面通知：${
        settings.desktopNotify !== false ? "开启" : "关闭"
      }`
    );
    let storageKb = 0;
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i) || "";
        storageKb += ((localStorage.getItem(key) || "").length + key.length);
      }
      storageKb = Math.round(storageKb / 1024);
    } catch (e) {
      storageKb = 0;
    }
    lines.push(`本地存储：约 ${storageKb} KB`);
    lines.push("");
    lines.push("【AI 配置（不含 API Key）】");
    lines.push(`服务商：${providerToAndroid(ai.provider) || "-"}`);
    lines.push(`模型：${ai.model || "-"}`);
    lines.push(`Base URL：${ai.baseUrl || "-"}`);
    lines.push(
      `配置状态：${
        ai.baseUrl && ai.apiKey && ai.model ? "已配置" : "未配置完整"
      } · AI 回复模式：${settings.autoReply ? "开启" : "关闭"}`
    );
    lines.push("");
    lines.push("【本地数据】");
    const applyRecords = getStoredJSON("applyRecords", []);
    let resumes = [];
    try {
      resumes = Array.isArray(state.resumeLibrary)
        ? state.resumeLibrary
        : getStoredJSON("resumeLibrary", []);
    } catch (e) {
      resumes = [];
    }
    let appliedCount = 0;
    try {
      appliedCount =
        typeof ApplicationStore !== "undefined" &&
        ApplicationStore.getAppliedCount
          ? ApplicationStore.getAppliedCount()
          : 0;
    } catch (e) {
      appliedCount = 0;
    }
    let takeoverCount = 0;
    try {
      takeoverCount =
        typeof TakeoverManager !== "undefined" && TakeoverManager.count
          ? TakeoverManager.count()
          : 0;
    } catch (e) {
      takeoverCount = 0;
    }
    lines.push(
      `简历 ${resumes.length} · 投递记录 ${
        Array.isArray(applyRecords) ? applyRecords.length : 0
      } · 已投递公司 ${appliedCount} · 人工接管 ${takeoverCount}`
    );
    try {
      if (typeof TaskQueue !== "undefined" && TaskQueue.getSummary) {
        const qs = TaskQueue.getSummary();
        if (qs) {
          lines.push(
            `任务队列：完成 ${qs.doneTasks}/${qs.totalTasks} · 成功 ${qs.success} · 跳过 ${qs.skipped} · 失败 ${qs.failed}`
          );
        }
      }
    } catch (e) {
      // ignore
    }
    try {
      if (typeof getRunStatusInfo === "function") {
        const statusInfo = getRunStatusInfo();
        if (statusInfo) {
          lines.push(
            `运行状态：${statusInfo.main}${
              statusInfo.detail ? " · " + statusInfo.detail : ""
            }`
          );
        }
      }
    } catch (e) {
      // ignore
    }
    lines.push("");
    lines.push(`【最近日志（${logs.length} 条，已脱敏）】`);
    if (!logs.length) {
      lines.push("（暂无日志）");
    } else {
      logs.forEach((line) =>
        lines.push(sanitizeDiagnosticText(line).slice(0, 500))
      );
    }
    return lines.join("\n");
  }

  function downloadTextFile(fileName, content, mime) {
    let url = "";
    try {
      const blob = new Blob([content], {
        type: mime || "text/plain;charset=utf-8",
      });
      url = URL.createObjectURL(blob);
    } catch (e) {
      url = "";
    }
    if (!url) {
      url = `data:${mime || "text/plain;charset=utf-8"};charset=utf-8,${encodeURIComponent(
        content
      )}`;
    }
    try {
      const link = document.createElement("a");
      link.href = url;
      link.download = fileName;
      link.style.display = "none";
      document.body.appendChild(link);
      link.click();
      if (typeof link.remove === "function") link.remove();
      if (String(url).startsWith("blob:") && typeof URL.revokeObjectURL === "function") {
        setTimeout(() => {
          try {
            URL.revokeObjectURL(url);
          } catch (e) {
            // ignore
          }
        }, 1500);
      }
    } catch (e) {
      // ignore
    }
  }

  function fallbackCopyText(text, done) {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      if (typeof ta.select === "function") ta.select();
      if (typeof document.execCommand === "function") {
        document.execCommand("copy");
      }
      if (typeof ta.remove === "function") ta.remove();
      if (typeof done === "function") done();
    } catch (e) {
      if (typeof showNotification === "function") {
        showNotification("复制失败，请手动选择复制", "error");
      }
    }
  }

  function copyTextToClipboard(text, successMessage) {
    const done = () => {
      if (typeof showNotification === "function") {
        showNotification(successMessage || "已复制到剪贴板");
      }
    };
    try {
      if (
        typeof navigator !== "undefined" &&
        navigator.clipboard &&
        typeof navigator.clipboard.writeText === "function"
      ) {
        navigator.clipboard
          .writeText(String(text || ""))
          .then(done)
          .catch(() => fallbackCopyText(String(text || ""), done));
        return true;
      }
    } catch (e) {
      // ignore
    }
    fallbackCopyText(String(text || ""), done);
    return true;
  }

  function createDataToolsPanel() {
    const panel = document.createElement("div");
    panel.id = "data-tools-panel";
    panel.className = "bhp-tab-panel";
    panel.style.display = "none";

    const makeTitle = (text) => {
      const el = document.createElement("div");
      el.className = "setting-item-title";
      el.style.fontWeight = "600";
      el.style.fontSize = "15px";
      el.style.margin = "4px 0 8px";
      el.textContent = text;
      return el;
    };
    const makeCard = () => {
      const el = document.createElement("div");
      el.className = "setting-item";
      el.style.display = "block";
      el.style.padding = "12px 14px";
      el.style.marginBottom = "12px";
      el.style.borderRadius = "14px";
      el.style.background = "rgba(255,255,255,0.55)";
      return el;
    };

    // 备份与恢复
    const backupCard = makeCard();
    backupCard.append(makeTitle("配置与数据备份（JSON，兼容 Android 模块）"));
    const backupDesc = document.createElement("p");
    backupDesc.className = "setting-item-desc";
    backupDesc.textContent =
      "导出的 JSON 与 BOSS Auto / 智联 Auto 控制端备份格式互通（schema 1），可互相导入恢复；包含筛选配置、AI 配置（可选 API Key）、简历、投递记录、公司去重缓存、自我介绍、队列断点与人工接管状态。";
    backupCard.append(backupDesc);
    const keyRow = document.createElement("label");
    keyRow.style.display = "flex";
    keyRow.style.alignItems = "center";
    keyRow.style.gap = "8px";
    keyRow.style.margin = "8px 0";
    keyRow.style.fontSize = "12px";
    const keyCheckbox = document.createElement("input");
    keyCheckbox.type = "checkbox";
    keyCheckbox.id = "backup-include-key";
    const keyText = document.createElement("span");
    keyText.textContent = "导出包含 AI API Key（明文保存，请妥善保管备份文件）";
    keyRow.append(keyCheckbox, keyText);
    backupCard.append(keyRow);
    const actionRow = document.createElement("div");
    actionRow.style.display = "flex";
    actionRow.style.flexWrap = "wrap";
    actionRow.style.gap = "8px";
    const exportBtn = document.createElement("button");
    exportBtn.type = "button";
    exportBtn.id = "backup-export-btn";
    exportBtn.className = "bhp-btn bhp-btn-soft bhp-btn-sm";
    exportBtn.textContent = "导出 JSON 备份";
    const importBtn = document.createElement("button");
    importBtn.type = "button";
    importBtn.id = "backup-import-btn";
    importBtn.className = "bhp-btn bhp-btn-soft bhp-btn-sm";
    importBtn.textContent = "导入 JSON 备份";
    const importInput = document.createElement("input");
    importInput.type = "file";
    importInput.id = "backup-file-input";
    importInput.accept = ".json,application/json";
    importInput.style.display = "none";
    const backupStatus = document.createElement("div");
    backupStatus.id = "backup-status";
    backupStatus.className = "bhp-field-hint";
    backupStatus.style.marginTop = "8px";
    backupStatus.textContent = "尚未导出备份";
    exportBtn.addEventListener("click", () => {
      try {
        const result = ConfigBackup.exportAndDownload(!!keyCheckbox.checked);
        backupStatus.textContent = `已导出备份：${result.fileName}（约 ${Math.max(
          1,
          Math.round(result.text.length / 1024)
        )} KB）${keyCheckbox.checked ? "，包含 AI API Key" : "，未包含 AI API Key"}`;
        if (typeof showNotification === "function") {
          showNotification("备份已导出");
        }
      } catch (e) {
        backupStatus.textContent = `导出失败：${e.message || e}`;
        if (typeof showNotification === "function") {
          showNotification("导出失败：" + (e.message || e), "error");
        }
      }
    });
    importBtn.addEventListener("click", () => {
      if (typeof importInput.click === "function") importInput.click();
    });
    importInput.addEventListener("change", async () => {
      const file = importInput.files && importInput.files[0];
      if (!file) return;
      try {
        let text = "";
        if (typeof file.text === "function") {
          text = await file.text();
        } else {
          text = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result || ""));
            reader.onerror = () => reject(new Error("读取文件失败"));
            reader.readAsText(file, "utf-8");
          });
        }
        let root;
        try {
          root = JSON.parse(text);
        } catch (e) {
          throw new Error("备份文件不是有效的 JSON");
        }
        const summary = ConfigBackup.summaryOf(root);
        const message =
          `确认导入备份？\n\n来源：${summary.app}\n导出时间：${
            summary.exportedAt
              ? new Date(summary.exportedAt).toLocaleString()
              : "未知"
          }\n包含 API Key：${
            summary.includesApiKey ? "是（将覆盖当前 Key）" : "否（保留当前 Key）"
          }\n简历：${summary.resumeCount} 份\n投递记录：${
            summary.recordCount
          } 条\n公司去重：${summary.deliveredCount} 条\n公司排除/黑名单：${
            summary.blackCount
          } 条\n\n导入将覆盖当前对应配置与本地数据，且不可撤销。`;
        if (typeof confirm === "function" && !confirm(message)) {
          importInput.value = "";
          return;
        }
        const result = ConfigBackup.importText(text);
        backupStatus.textContent = `导入成功：已恢复 ${result.resumeCount} 份简历、${result.recordCount} 条投递记录、${result.blackCount} 个公司排除词与 ${result.deliveredCount} 条公司去重缓存；界面已刷新`;
        if (typeof showNotification === "function") {
          showNotification("备份已导入并生效");
        }
      } catch (e) {
        backupStatus.textContent = `导入失败：${e.message || e}`;
        if (typeof showNotification === "function") {
          showNotification("导入失败：" + (e.message || e), "error");
        }
      } finally {
        importInput.value = "";
      }
    });
    actionRow.append(exportBtn, importBtn, importInput);
    backupCard.append(actionRow, backupStatus);

    // 诊断中心
    const diagCard = makeCard();
    diagCard.append(makeTitle("诊断中心（脱敏报告）"));
    const diagDesc = document.createElement("p");
    diagDesc.className = "setting-item-desc";
    diagDesc.textContent =
      "展示脚本版本、浏览器环境、通知权限、AI 服务商 / 模型（不含 API Key）、本地数据数量与脱敏后的最近日志，用于排查问题或反馈。";
    diagCard.append(diagDesc);
    const diagPre = document.createElement("pre");
    diagPre.id = "diag-summary";
    diagPre.style.whiteSpace = "pre-wrap";
    diagPre.style.wordBreak = "break-word";
    diagPre.style.fontSize = "11.5px";
    diagPre.style.lineHeight = "16px";
    diagPre.style.maxHeight = "190px";
    diagPre.style.overflow = "auto";
    diagPre.style.margin = "8px 0";
    diagPre.style.padding = "10px";
    diagPre.style.borderRadius = "10px";
    diagPre.style.background = "rgba(255,255,255,0.5)";
    diagPre.textContent = "点击「刷新诊断」查看运行环境与脱敏日志";
    const diagRow = document.createElement("div");
    diagRow.style.display = "flex";
    diagRow.style.flexWrap = "wrap";
    diagRow.style.gap = "8px";
    const diagRefreshBtn = document.createElement("button");
    diagRefreshBtn.type = "button";
    diagRefreshBtn.id = "diag-refresh-btn";
    diagRefreshBtn.className = "bhp-btn bhp-btn-soft bhp-btn-sm";
    diagRefreshBtn.textContent = "刷新诊断";
    const diagCopyBtn = document.createElement("button");
    diagCopyBtn.type = "button";
    diagCopyBtn.id = "diag-copy-btn";
    diagCopyBtn.className = "bhp-btn bhp-btn-soft bhp-btn-sm";
    diagCopyBtn.textContent = "复制诊断报告";
    diagRefreshBtn.addEventListener("click", () => refreshDataToolsPanel());
    diagCopyBtn.addEventListener("click", () => {
      copyTextToClipboard(buildDiagnosticReport(), "已复制脱敏诊断报告到剪贴板");
    });
    diagRow.append(diagRefreshBtn, diagCopyBtn);
    diagCard.append(diagPre, diagRow);

    // 帮助中心
    const helpCard = makeCard();
    helpCard.append(makeTitle("帮助中心"));
    const addDetail = (title, paragraphs) => {
      const details = document.createElement("details");
      details.style.margin = "6px 0";
      const summary = document.createElement("summary");
      summary.style.cursor = "pointer";
      summary.style.fontSize = "12.5px";
      summary.style.fontWeight = "600";
      summary.textContent = title;
      details.append(summary);
      paragraphs.forEach((text) => {
        const p = document.createElement("p");
        p.className = "bhp-field-hint";
        p.style.lineHeight = "18px";
        p.textContent = text;
        details.append(p);
      });
      helpCard.append(details);
    };
    addDetail("快速上手（4 步）", [
      "1. 在控制中心 → AI 与简历上传简历并完成 AI 分析；在 AI 模型接口选择服务商、填写 API Key 与模型名称，并点击测试连接。",
      "2. 在职位列表页填写筛选条件（职位名 / 公司 / 标签包含排除词、地区、薪资、经验学历、招聘者状态），设置每日上限与随机延迟后保存。",
      "3. 点击「启动海投」，脚本按地区顺序生成任务队列并保存断点，支持 HR 在线优先与匹配度排序。",
      "4. 在聊天页点击「开始智能聊天」；HR 提到面试 / 到岗 / 联系方式 / 录用 / 薪资等关键消息时会提醒并自动转人工接管。",
    ]);
    addDetail("权限、通知与后台运行", [
      "推荐使用最新版 Chrome / Edge + Tampermonkey 或 Violentmonkey；桌面通知首次使用需在浏览器中允许通知权限。",
      "浏览器切到后台、最小化窗口或仅关闭屏幕时脚本会继续运行；如果电脑进入睡眠 / 休眠，系统和浏览器会被挂起，请在系统电源设置中将睡眠设为「从不」。",
      "可在「高级策略」设置运行时段（24 小时制，如 9-23），非运行时段自动暂停，时段内自动继续。",
    ]);
    addDetail("投递队列、风控与人工接管", [
      "开启「按地区顺序」后会生成跨城市任务队列；当前页面没有下一城市岗位时会暂停并提醒，切换城市后点击「继续海投」即可，不重复处理已完成岗位。",
      "临时「操作频繁 / 请求频繁 / 休息一会再试」进入约 5 分钟冷却并自动继续；每日上限自动停止并保留断点；验证码 / 安全验证 / 账号安全风控会立即暂停并等待人工处理后继续。",
      "被人工接管的会话会暂停 AI 自动回复，可在聊天页点击按钮恢复自动回复；恢复后关键消息仍会提醒。",
    ]);
    addDetail("定时投递与自动关机", [
      "在「高级策略 → 每日开始投递时间」设置每天的开始时间（如 09:30），到点前点击「启动海投」会自动等待，到点后自动开始；留空表示不限开始时间，运行时段仍会生效。",
      "在「高级策略 → 投递工作日」可勾选周一至周日，或快速选择「工作日 / 周末」；未设置或全部选中表示每天，非投递工作日会自动等待到下一个允许的工作日。",
      "开启「投递完成后自动关机」后，任务队列全部完成或达到每日上限时会调用本机关机助手。需先在电脑上运行 shutdown-helper.ps1 并填写生成的令牌；关机倒计时默认 60 秒，可在设置中调整。",
      "关机助手仅监听本机 127.0.0.1:47821，并校验令牌；如临时取消关机，可在 Windows 命令行执行 shutdown /a。",
    ]);
    addDetail("备份与跨端迁移", [
      "导出 JSON 后可在 Android 端 BOSS Auto / 智联 Auto 的「配置与数据备份」中导入，也可在本脚本中导入 Android 端导出的 JSON。",
      "导入会覆盖当前对应的筛选配置、AI 配置、简历、投递记录、公司去重缓存、队列断点与人工接管状态，建议先导出当前备份。",
      "导入不含 API Key 的备份时会保留当前浏览器已填写的 Key；导出包含 API Key 的备份请妥善保管。",
    ]);

    panel.append(backupCard, diagCard, helpCard);
    panel.__backupStatus = backupStatus;
    panel.__diagPre = diagPre;
    panel.__keyCheckbox = keyCheckbox;
    return panel;
  }

  function refreshDataToolsPanel() {
    const panel = document.getElementById("data-tools-panel");
    if (!panel) return;
    try {
      const diagPre = panel.__diagPre;
      if (diagPre) {
        const report = buildDiagnosticReport();
        diagPre.textContent = report.split("\n").slice(0, 24).join("\n");
      }
      const status = panel.__backupStatus;
      if (status && !status.textContent) {
        status.textContent = "尚未导出备份";
      }
    } catch (e) {
      // ignore
    }
  }

  const UI = {
    PAGE_TYPES: {
      JOB_LIST: "jobList",
      CHAT: "chat",
    },

    currentPageType: null,

    init() {
      this.currentPageType = ZhaopinSite.isChatPage()
        ? this.PAGE_TYPES.CHAT
        : this.PAGE_TYPES.JOB_LIST;
      this._applyTheme();
      this.createControlPanel();
      this.createMiniIcon();

      if (this.currentPageType === this.PAGE_TYPES.JOB_LIST && !state.isRunning) {
        setTimeout(() => {
          Core.loadAndDisplayComments();
        }, 500);
      }

      this.setupJobCardClickListener();
    },

    setupJobCardClickListener() {
      if (this.currentPageType === this.PAGE_TYPES.JOB_LIST) {
        document.addEventListener("click", (e) => {
          const jobCard = e.target.closest(".job-card");
          if (jobCard && !state.isRunning) {
            setTimeout(() => {
              Core.loadAndDisplayComments();
            }, 500);
          }
        });
      }
    },

    createControlPanel() {
      if (document.getElementById("boss-pro-panel")) {
        document.getElementById("boss-pro-panel").remove();
      }

      elements.panel = this._createPanel();

      const header = this._createHeader();
      const statusBar = this._createRunStatus();
      const controls = this._createPageControls();
      const dashboard = this._createDashboard();
      elements.log = this._createLogger();

      const logConsole = document.createElement("div");
      logConsole.className = "bhp-console";
      const logConsoleHead = document.createElement("div");
      logConsoleHead.className = "bhp-console-head";
      const logConsoleTitle = document.createElement("span");
      logConsoleTitle.className = "bhp-console-title";
      logConsoleTitle.textContent = "实时动态";
      const logConsoleState = document.createElement("span");
      logConsoleState.className = "bhp-console-state";
      logConsoleState.innerHTML = "<i></i>本地运行";
      elements.logConsoleState = logConsoleState;

      const logTools = document.createElement("div");
      logTools.className = "bhp-console-tools";
      const logSearchInput = document.createElement("input");
      logSearchInput.type = "search";
      logSearchInput.className = "bhp-log-search-input";
      logSearchInput.placeholder = "搜索动态...";
      logSearchInput.title = "搜索实时动态";
      logSearchInput.setAttribute("aria-label", "搜索实时动态");
      logSearchInput.autocomplete = "off";
      logSearchInput.spellcheck = false;
      elements.logSearchInput = logSearchInput;

      const logCopyBtn = document.createElement("button");
      logCopyBtn.type = "button";
      logCopyBtn.className = "bhp-log-tool-btn";
      logCopyBtn.textContent = "复制";
      logCopyBtn.title = "复制当前显示的动态";
      elements.logCopyBtn = logCopyBtn;

      const logExportBtn = document.createElement("button");
      logExportBtn.type = "button";
      logExportBtn.className = "bhp-log-tool-btn";
      logExportBtn.textContent = "导出";
      logExportBtn.title = "导出全部动态为 TXT 日志文件";
      elements.logExportBtn = logExportBtn;

      const logExpandBtn = document.createElement("button");
      logExpandBtn.type = "button";
      logExpandBtn.className = "bhp-log-tool-btn";
      logExpandBtn.textContent = "放大";
      logExpandBtn.title = "放大动态面板";
      elements.logExpandBtn = logExpandBtn;

      logTools.append(logSearchInput, logCopyBtn, logExportBtn, logExpandBtn);
      logConsoleHead.append(logConsoleTitle, logConsoleState, logTools);
      logConsole.append(logConsoleHead, elements.log);

      logSearchInput.addEventListener("input", () => {
        this.applyLogSearchFilter(logSearchInput.value);
      });
      logSearchInput.addEventListener("keydown", (e) => {
        if (e.key === "Escape" && logSearchInput.value) {
          logSearchInput.value = "";
          this.applyLogSearchFilter("");
          e.stopPropagation();
        }
      });
      logCopyBtn.addEventListener("click", () => this.copyLogs());
      logExportBtn.addEventListener("click", () => this.exportLogs());
      logExpandBtn.addEventListener("click", () => this.toggleLogFocus());

      const footer = this._createFooter();

      elements.panel.append(
        ...[header, statusBar, controls, dashboard, logConsole, footer].filter(
          Boolean
        )
      );
      document.body.appendChild(elements.panel);
      AutoUpdate.syncBanner();
      this._makeDraggable(elements.panel);
      updateDashboard();
      updateDailyApplyDisplay();
      updateApiCacheDisplay();
      renderQueuePanel();
      updateRunStatus();
      if (!UI._runStatusTimer) {
        UI._runStatusTimer = setInterval(() => updateRunStatus(), 1000);
      }
    },

    _createRunStatus() {
      const bar = document.createElement("div");
      bar.id = "bhp-run-status";
      bar.className = "bhp-run-status is-idle";
      bar.dataset.status = "idle";

      const dot = document.createElement("span");
      dot.className = "bhp-run-status-dot";

      const textWrap = document.createElement("div");
      textWrap.className = "bhp-run-status-main";
      const main = document.createElement("span");
      main.className = "bhp-run-status-text";
      main.textContent = "未运行";
      const detail = document.createElement("span");
      detail.className = "bhp-run-status-detail";
      detail.textContent = "配置筛选条件后点击启动";
      textWrap.append(main, detail);

      const badge = document.createElement("span");
      badge.className = "bhp-run-status-badge";
      badge.textContent = "就绪";

      bar.append(dot, textWrap, badge);
      elements.runStatusBar = bar;
      elements.runStatusText = main;
      elements.runStatusDetail = detail;
      elements.runStatusBadge = badge;
      return bar;
    },

    _applyTheme() {
      CONFIG.COLORS =
        this.currentPageType === this.PAGE_TYPES.JOB_LIST
          ? this.THEMES.JOB_LIST
          : this.THEMES.CHAT;

      const rootStyle = document.documentElement.style;
      rootStyle.setProperty("--primary-color", CONFIG.COLORS.primary);
      rootStyle.setProperty("--primary-rgb", CONFIG.COLORS.rgb);
      rootStyle.setProperty("--bhp-primary-2", CONFIG.COLORS.primary2);
      rootStyle.setProperty("--secondary-color", CONFIG.COLORS.secondary);
      rootStyle.setProperty("--accent-color", CONFIG.COLORS.accent);
      rootStyle.setProperty("--neutral-color", CONFIG.COLORS.neutral);
    },

    THEMES: {
      JOB_LIST: {
        primary: "#2563eb",
        primary2: "#4f46e5",
        rgb: "37, 99, 235",
        secondary: "#f8fafc",
        accent: "#e0e7ff",
        neutral: "#64748b",
      },
      CHAT: {
        primary: "#059669",
        primary2: "#0d9488",
        rgb: "5, 150, 105",
        secondary: "#f0fdf4",
        accent: "#d1fae5",
        neutral: "#64748b",
      },
    },

    _logoIcon() {
      return `<svg viewBox="0 0 48 48" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><path d="M9.5 15.5L21.2 34.2C22.6 36.6 25.4 36.6 26.8 34.2L38.5 15.5" stroke="currentColor" stroke-width="5.4" stroke-linecap="round" stroke-linejoin="round"/><path d="M24 5.6L25.75 10.1L30.25 11.85L25.75 13.6L24 18.1L22.25 13.6L17.75 11.85L22.25 10.1L24 5.6Z" fill="currentColor"/></svg>`;
    },

    _createPanel() {
      const panel = document.createElement("div");
      panel.id = "boss-pro-panel";
      panel.className =
        this.currentPageType === this.PAGE_TYPES.JOB_LIST
          ? "boss-joblist-panel bhp-panel"
          : "boss-chat-panel bhp-panel";
      return panel;
    },

    _createHeader() {
      const header = document.createElement("div");
      header.className =
        this.currentPageType === this.PAGE_TYPES.JOB_LIST
          ? "boss-header bhp-panel-top"
          : "boss-chat-header bhp-panel-top";

      const title = this._createTitle();

      const buttonContainer = document.createElement("div");
      buttonContainer.className = "bhp-header-actions";

      const buttonTitles =
        this.currentPageType === this.PAGE_TYPES.JOB_LIST
          ? {
              activate: "激活插件",
              settings: "插件设置",
              close: "最小化海投面板",
            }
          : {
              activate: "激活插件",
              settings: "海投设置",
              close: "最小化聊天面板",
            };

      const activationIcon = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8l4.5 3L12 4l4.5 7L21 8l-2 10H5L3 8z"/><path d="M5 21h14"/></svg>`;
      const settingsIcon = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`;
      const linksIcon = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.07 0l2.12-2.12a5 5 0 0 0-7.07-7.07L10.94 5"/><path d="M14 11a5 5 0 0 0-7.07 0L4.81 13.12a5 5 0 0 0 7.07 7.07L13.06 19"/></svg>`;
      const minimizeIcon = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M5 12h14"/></svg>`;

      const activationBtn = this._createIconButton(
        activationIcon,
        () => showActivationDialog(),
        buttonTitles.activate
      );
      const settingsBtn = this._createIconButton(
        settingsIcon,
        () => showSettingsDialog(),
        buttonTitles.settings
      );
      const linksBtn = this._createIconButton(
        linksIcon,
        () => showFriendLinksDialog(),
        "友情链接"
      );
      const closeBtn = this._createIconButton(
        minimizeIcon,
        () => {
          state.isMinimized = true;
          elements.panel.style.transform = "translateY(160%)";
          elements.panel.style.opacity = "0";
          elements.panel.style.pointerEvents = "none";
          elements.miniIcon.style.display = "flex";
        },
        buttonTitles.close
      );

      buttonContainer.append(activationBtn, linksBtn, settingsBtn, closeBtn);
      header.append(title, buttonContainer);
      return header;
    },

    _createTitle() {
      const title = document.createElement("div");
      title.className = "bhp-brand";

      const isJobList = this.currentPageType === this.PAGE_TYPES.JOB_LIST;
      const mainTitle = isJobList ? BRAND.name : BRAND.chatName;
      const subTitle = isJobList ? BRAND.tagline : BRAND.chatTagline;
      const titleWithoutPrefix = mainTitle.replace(
        new RegExp(`^${BRAND.prefix}`),
        ""
      );

      title.innerHTML = `
        <div class="bhp-brand-icon">${this._logoIcon()}</div>
        <div class="bhp-brand-text">
          <h3 class="bhp-brand-title"><span class="bhp-brand-accent">${BRAND.prefix}</span>${titleWithoutPrefix}<span class="bhp-brand-ver">v${BRAND.version}</span></h3>
          <span class="bhp-brand-sub">${subTitle}</span>
        </div>
      `;
      const versionBadge = title.querySelector(".bhp-brand-ver");
      if (versionBadge) {
        versionBadge.title = "点击检查更新";
        versionBadge.addEventListener("mousedown", (e) => e.stopPropagation());
        versionBadge.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          AutoUpdate.check(true);
        });
      }
      return title;
    },

    _createPageControls() {
      if (this.currentPageType === this.PAGE_TYPES.JOB_LIST) {
        return this._createJobListControls();
      }
      return this._createChatControls();
    },

    _createJobListControls() {
      const container = document.createElement("div");
      container.className = "boss-joblist-controls";
      container.append(this._createFilterContainer());
      return container;
    },

    _createChatControls() {
      const container = document.createElement("section");
      container.className = "boss-chat-controls bhp-section";

      const head = document.createElement("div");
      head.className = "bhp-section-head";
      const title = document.createElement("span");
      title.className = "bhp-section-title";
      title.textContent = "沟通策略";
      const badge = document.createElement("span");
      badge.className = "bhp-section-badge";
      badge.textContent = "AI 结构化回复";
      head.append(title, badge);

      const grid = document.createElement("div");
      grid.className = "bhp-filter-grid";

      const communicationIncludeCol = this._createInputControl(
        "沟通岗位包含",
        "communication-include",
        "如：技术,产品,设计"
      );

      const communicationModeCol = this._createSelectControl(
        "沟通模式",
        "communication-mode-selector",
        [
          { value: "new-only", text: "仅新消息" },
          { value: "auto", text: "自动轮询" },
        ]
      );

      elements.communicationIncludeInput =
        communicationIncludeCol.querySelector("input");
      elements.communicationModeSelector =
        communicationModeCol.querySelector("select");
      if (!isVipActive()) {
        markVipLockedField(
          communicationIncludeCol,
          elements.communicationIncludeInput,
          "沟通岗位包含"
        );
      }
      grid.append(communicationIncludeCol, communicationModeCol);

      elements.communicationModeSelector.addEventListener("change", (e) => {
        settings.communicationMode = e.target.value;
        saveSettings();
      });

      elements.communicationIncludeInput.addEventListener("input", (e) => {
        settings.communicationIncludeKeywords = e.target.value;
        saveSettings();
      });

      const takeoverBar = document.createElement("div");
      takeoverBar.className = "bhp-takeover-bar";
      const takeoverStatusText = document.createElement("span");
      takeoverStatusText.className = "bhp-takeover-status";
      takeoverStatusText.textContent = "人工接管：打开会话后可接管当前 HR";
      const takeoverBtn = document.createElement("button");
      takeoverBtn.type = "button";
      takeoverBtn.className = "bhp-takeover-btn";
      takeoverBtn.textContent = "人工接管当前会话";
      takeoverBtn.addEventListener("click", () => toggleCurrentChatTakeover());
      elements.takeoverStatusText = takeoverStatusText;
      elements.takeoverBtn = takeoverBtn;
      takeoverBar.append(takeoverStatusText, takeoverBtn);

      elements.controlBtn = this._createTextButton(
        "开始智能聊天",
        "primary",
        () => {
          toggleChatProcess();
        }
      );

      const hint = document.createElement("div");
      hint.className = "bhp-field-hint";
      hint.textContent = "关键词支持中英文逗号分隔，留空匹配全部岗位；回复内容由 AI 结合简历、岗位与最近 20 条对话生成；HR 提到面试/联系方式/录用/薪资等关键消息时会提醒并自动转人工接管";

      const actionDock = document.createElement("div");
      actionDock.className = "bhp-action-dock";
      actionDock.append(elements.controlBtn, hint);
      container.append(head, grid, takeoverBar, actionDock);
      return container;
    },

    _createFilterContainer() {
      const filterContainer = document.createElement("section");
      filterContainer.className = "bhp-section";

      const head = document.createElement("div");
      head.className = "bhp-section-head";
      const title = document.createElement("span");
      title.className = "bhp-section-title";
      title.textContent = "筛选工作台";
      const badge = document.createElement("span");
      badge.className = "bhp-section-badge";
      badge.textContent = "多维精准匹配";
      head.append(title, badge);

      const preferences = loadFilterPreferences();

      const includeFilterCol = this._createInputControl(
        "职位名包含",
        "include-filter",
        "如：前端，开发"
      );
      const excludeFilterCol = this._createInputControl(
        "职位名排除",
        "exclude-filter",
        "如：销售，外包"
      );
      const companyIncludeCol = this._createInputControl(
        "公司包含词",
        "company-include-filter",
        "如：科技，网络（留空不限）"
      );
      const companyExcludeCol = this._createInputControl(
        "公司排除词",
        "company-exclude-filter",
        "如：外包，人力资源，培训"
      );
      const tagIncludeCol = this._createInputControl(
        "标签包含词",
        "tag-include-filter",
        "如：双休，五险一金"
      );
      const tagExcludeCol = this._createInputControl(
        "标签排除词",
        "tag-exclude-filter",
        "如：销售，单休，996"
      );
      const locationFilterCol = this._createInputControl(
        "目标地区",
        "location-filter",
        "如：成都，重庆，昆明"
      );
      const salaryMinCol = this._createInputControl(
        "薪资下限（K）",
        "salary-min-filter",
        "不限"
      );
      const salaryMaxCol = this._createInputControl(
        "薪资上限（K）",
        "salary-max-filter",
        "不限"
      );
      const detailExcludeCol = this._createInputControl(
        "详情排除词",
        "detail-exclude-filter",
        "如：外包，中介，销售"
      );
      const officialExperienceCol = this._createSelectControl(
        "我的经验（官方筛选）",
        "official-experience-select",
        OFFICIAL_EXPERIENCE_OPTIONS
      );
      const officialEducationCol = this._createSelectControl(
        "我的学历（官方筛选）",
        "official-education-select",
        OFFICIAL_EDUCATION_OPTIONS
      );

      locationFilterCol.classList.add("is-full");
      detailExcludeCol.classList.add("is-full");

      const locationInputEl = locationFilterCol.querySelector("input");
      const locationInputRow = document.createElement("div");
      locationInputRow.className = "bhp-location-row";

      const vipActive = isVipActive();
      const locationOrderToggle = createToggleSwitch(
        "location-order",
        vipActive && preferences.locationOrder !== false,
        (checked) => {
          state.locationOrderEnabled = !!checked;
          saveFilterPreferences();
        },
        true
      );
      locationOrderToggle.classList.add("bhp-location-order-toggle");
      const locationOrderText = document.createElement("span");
      locationOrderText.className = "bhp-location-order-text";
      locationOrderText.textContent = "按地区顺序";
      locationOrderText.title = "开启后按地区填写顺序逐地区投递";
      locationOrderText.addEventListener("click", () => {
        const switchEl = locationOrderToggle.querySelector(".toggle-switch");
        if (switchEl) switchEl.click();
      });
      const locationOrderWrap = document.createElement("div");
      locationOrderWrap.className = "bhp-location-order";
      locationOrderWrap.append(locationOrderText, locationOrderToggle);

      locationFilterCol.insertBefore(locationInputRow, locationInputEl);
      locationInputRow.append(locationInputEl, locationOrderWrap);

      elements.locationOrderInput = locationOrderToggle.querySelector(
        'input[type="checkbox"]'
      );
      const locationOrderHint = document.createElement("div");
      locationOrderHint.className = "bhp-field-hint bhp-location-order-hint";
      locationOrderHint.textContent =
        "开启后生成跨城市任务队列：例如「成都，重庆，昆明」，先处理成都并保存断点；当前页面没有下一城市岗位时会暂停提醒，切换城市后点击继续即可接着投。关闭则按页面原顺序投递。";
      locationFilterCol.append(locationOrderHint);

      const createOptionSwitch = (
        id,
        labelText,
        checked,
        title,
        onChange,
        requiresActivation = false
      ) => {
        const wrap = document.createElement("div");
        wrap.className = "bhp-option-switch";
        wrap.title = title || labelText;
        const text = document.createElement("span");
        text.className = "bhp-option-switch-text";
        text.textContent = labelText;
        const toggle = createToggleSwitch(
          id,
          checked,
          onChange,
          requiresActivation
        );
        text.addEventListener("click", () => {
          const switchEl = toggle.querySelector(".toggle-switch");
          if (switchEl) switchEl.click();
        });
        wrap.append(toggle, text);
        return { wrap, input: toggle.querySelector('input[type="checkbox"]') };
      };

      const resumeSwitch = createOptionSwitch(
        "resume-enabled",
        "断点续投",
        vipActive && preferences.resume !== false,
        "自动保存已处理岗位，刷新页面或休息后可接着投；队列完成后自动开始新一轮",
        (checked) => {
          state.resumeEnabled = !!checked;
          saveFilterPreferences();
        },
        true
      );
      const onlineFirstSwitch = createOptionSwitch(
        "online-first",
        "HR 在线优先",
        vipActive && preferences.onlineFirst !== false,
        "同一城市内优先投递 HR 当前在线的岗位",
        (checked) => {
          state.onlineFirst = !!checked;
          saveFilterPreferences();
        },
        true
      );
      const matchSortSwitch = createOptionSwitch(
        "match-sort",
        "匹配度排序",
        vipActive && preferences.matchSort !== false,
        "综合职位名、简历技能/求职意向、福利标签和 HR 活跃度计算匹配分，从高到低投递",
        (checked) => {
          state.matchSortEnabled = !!checked;
          saveFilterPreferences();
        },
        true
      );
      elements.resumeEnabledInput = resumeSwitch.input;
      elements.onlineFirstInput = onlineFirstSwitch.input;
      elements.matchSortInput = matchSortSwitch.input;

      const quickToggles = document.createElement("div");
      quickToggles.className = "bhp-filter-toggles";
      quickToggles.append(
        resumeSwitch.wrap,
        onlineFirstSwitch.wrap,
        matchSortSwitch.wrap
      );

      elements.includeInput = includeFilterCol.querySelector("input");
      elements.excludeInput = excludeFilterCol.querySelector("input");
      elements.companyIncludeInput = companyIncludeCol.querySelector("input");
      elements.companyExcludeInput = companyExcludeCol.querySelector("input");
      elements.tagIncludeInput = tagIncludeCol.querySelector("input");
      elements.tagExcludeInput = tagExcludeCol.querySelector("input");
      elements.locationInput = locationFilterCol.querySelector("input");
      elements.salaryMinInput = salaryMinCol.querySelector("input");
      elements.salaryMaxInput = salaryMaxCol.querySelector("input");
      elements.detailExcludeInput = detailExcludeCol.querySelector("input");
      elements.officialExperienceSelect =
        officialExperienceCol.querySelector("select");
      elements.officialEducationSelect =
        officialEducationCol.querySelector("select");

      elements.includeInput.value = preferences.include || "";
      elements.excludeInput.value = preferences.exclude || "";
      elements.companyIncludeInput.value = preferences.companyInclude || "";
      elements.companyExcludeInput.value = preferences.companyExclude || "";
      elements.tagIncludeInput.value = preferences.tagInclude || "";
      elements.tagExcludeInput.value = preferences.tagExclude || "";
      elements.locationInput.value = preferences.location || "";
      state.locationOrderEnabled = vipActive
        ? elements.locationOrderInput
          ? !!elements.locationOrderInput.checked
          : preferences.locationOrder !== false
        : false;
      state.resumeEnabled = vipActive
        ? elements.resumeEnabledInput
          ? !!elements.resumeEnabledInput.checked
          : preferences.resume !== false
        : false;
      state.onlineFirst = vipActive
        ? elements.onlineFirstInput
          ? !!elements.onlineFirstInput.checked
          : preferences.onlineFirst !== false
        : false;
      state.matchSortEnabled = vipActive
        ? elements.matchSortInput
          ? !!elements.matchSortInput.checked
          : preferences.matchSort !== false
        : false;
      elements.salaryMinInput.value = preferences.salaryMin || "";
      elements.salaryMaxInput.value = preferences.salaryMax || "";
      elements.detailExcludeInput.value = preferences.detailExclude || "";
      elements.officialExperienceSelect.value =
        settings.officialExperience || "不限";
      elements.officialEducationSelect.value =
        settings.officialEducation || "不限";

      elements.officialExperienceSelect.addEventListener("change", (e) => {
        settings.officialExperience = e.target.value || "不限";
        saveSettings();
      });
      elements.officialEducationSelect.addEventListener("change", (e) => {
        settings.officialEducation = e.target.value || "不限";
        saveSettings();
      });

      elements.salaryMinInput.inputMode = "decimal";
      elements.salaryMaxInput.inputMode = "decimal";

      [
        elements.includeInput,
        elements.excludeInput,
        elements.companyIncludeInput,
        elements.companyExcludeInput,
        elements.tagIncludeInput,
        elements.tagExcludeInput,
        elements.locationInput,
        elements.salaryMinInput,
        elements.salaryMaxInput,
        elements.detailExcludeInput,
      ].forEach((input) => {
        input.addEventListener("input", saveFilterPreferences);
      });

      if (!vipActive) {
        [
          [excludeFilterCol, elements.excludeInput, "职位名排除"],
          [companyIncludeCol, elements.companyIncludeInput, "公司包含词"],
          [companyExcludeCol, elements.companyExcludeInput, "公司排除词"],
          [tagIncludeCol, elements.tagIncludeInput, "标签包含词"],
          [tagExcludeCol, elements.tagExcludeInput, "标签排除词"],
          [
            locationFilterCol,
            elements.locationInput,
            "目标地区与跨城市任务队列",
          ],
          [salaryMinCol, elements.salaryMinInput, "薪资下限"],
          [salaryMaxCol, elements.salaryMaxInput, "薪资上限"],
          [
            officialExperienceCol,
            elements.officialExperienceSelect,
            "官方经验筛选",
          ],
          [
            officialEducationCol,
            elements.officialEducationSelect,
            "官方学历筛选",
          ],
          [detailExcludeCol, elements.detailExcludeInput, "详情排除词"],
        ].forEach(([field, control, name]) => {
          markVipLockedField(field, control, name);
        });
        [
          resumeSwitch.wrap,
          onlineFirstSwitch.wrap,
          matchSortSwitch.wrap,
        ].forEach((wrap) => {
          wrap.classList.add("is-vip-locked");
          const textEl = wrap.querySelector(".bhp-option-switch-text");
          if (textEl && !textEl.querySelector(".bhp-vip-tag")) {
            const tag = document.createElement("span");
            tag.className = "bhp-vip-tag";
            tag.textContent = "VIP";
            textEl.appendChild(tag);
          }
        });
      }

      const grid = document.createElement("div");
      grid.className = "bhp-filter-grid";
      grid.append(
        includeFilterCol,
        excludeFilterCol,
        companyIncludeCol,
        companyExcludeCol,
        tagIncludeCol,
        tagExcludeCol,
        locationFilterCol,
        salaryMinCol,
        salaryMaxCol,
        officialExperienceCol,
        officialEducationCol,
        detailExcludeCol
      );

      const queuePanel = this._createQueuePanel();

      const hint = document.createElement("div");
      hint.className = "bhp-field-hint";
      hint.textContent =
        "关键词用中英文逗号分隔，留空不限；公司/标签词命中任一即生效；薪资按 K 计算，区间重叠即匹配；经验 / 学历按 智联官方标签过滤，要求高于自身条件的岗位会自动跳过";

      elements.controlBtn = this._createTextButton(
        "启动海投",
        "primary",
        () => {
          toggleProcess();
        }
      );

      const actionDock = document.createElement("div");
      actionDock.className = "bhp-action-dock";
      actionDock.append(elements.controlBtn, hint);
      filterContainer.append(
        head,
        grid,
        quickToggles,
        queuePanel,
        actionDock
      );
      return filterContainer;
    },

    _createQueuePanel() {
      const panelEl = document.createElement("div");
      panelEl.id = "bhp-queue-panel";
      panelEl.className = "bhp-queue-panel";

      const head = document.createElement("div");
      head.className = "bhp-queue-head";
      const title = document.createElement("span");
      title.className = "bhp-queue-title";
      title.textContent = "跨城市任务队列";
      const summary = document.createElement("span");
      summary.className = "bhp-queue-summary is-idle";
      summary.textContent = "待开始";
      const resetBtn = document.createElement("button");
      resetBtn.type = "button";
      resetBtn.className = "bhp-queue-reset";
      resetBtn.textContent = "重置队列";
      resetBtn.title = "清空任务队列与断点进度";
      resetBtn.addEventListener("click", () => {
        if (state.isRunning) {
          showNotification("请先停止海投再重置任务队列", "error");
          return;
        }
        TaskQueue.reset();
        if (typeof Core !== "undefined" && Core.log) {
          Core.log("已重置任务队列与断点进度");
        }
        showNotification("已重置任务队列与断点进度");
        updateRunStatus();
      });
      head.append(title, summary, resetBtn);

      const list = document.createElement("div");
      list.className = "bhp-queue-list";

      const hint = document.createElement("div");
      hint.className = "bhp-queue-hint";
      hint.textContent =
        "逐个城市推进并自动保存断点；当前页面缺少下一城市岗位时会暂停提醒，切换城市后点击继续即可，不会重复投递已处理岗位。";

      panelEl.append(head, list, hint);
      elements.queuePanel = panelEl;
      elements.queueList = list;
      elements.queueSummary = summary;
      elements.queueResetBtn = resetBtn;
      return panelEl;
    },

    _createInputControl(labelText, id, placeholder) {
      const controlCol = document.createElement("div");
      controlCol.className = "bhp-field";

      const label = document.createElement("label");
      label.className = "bhp-field-label";
      label.setAttribute("for", id);
      label.textContent = labelText;

      const input = document.createElement("input");
      input.id = id;
      input.type = "text";
      input.autocomplete = "off";
      input.placeholder = placeholder;
      input.className = "bhp-input";

      controlCol.append(label, input);
      return controlCol;
    },

    _createSelectControl(labelText, id, options) {
      const controlCol = document.createElement("div");
      controlCol.className = "bhp-field";

      const label = document.createElement("label");
      label.className = "bhp-field-label";
      label.setAttribute("for", id);
      label.textContent = labelText;

      const select = document.createElement("select");
      select.id = id;
      select.className = "bhp-select";

      options.forEach((option) => {
        const opt = document.createElement("option");
        opt.value = option.value;
        opt.textContent = option.text;
        select.appendChild(opt);
      });

      controlCol.append(label, select);
      return controlCol;
    },

    _createDashboard() {
      if (this.currentPageType !== this.PAGE_TYPES.JOB_LIST) return null;

      const container = document.createElement("section");
      container.id = "boss-dashboard";
      container.className = "bhp-stats";

      const header = document.createElement("div");
      header.className = "bhp-stats-head";

      const title = document.createElement("span");
      title.className = "bhp-stats-title";
      title.textContent = "运行概览";

      const resetBtn = document.createElement("button");
      resetBtn.type = "button";
      resetBtn.className = "bhp-link-btn";
      resetBtn.textContent = "重置统计";
      resetBtn.addEventListener("click", () => resetRunStats());

      header.append(title, resetBtn);

      const statsRow = document.createElement("div");
      statsRow.className = "bhp-stats-grid";

      const statConfigs = [
        { key: "scanned", label: "扫描" },
        { key: "matched", label: "匹配" },
        { key: "success", label: "成功" },
        { key: "skipped", label: "跳过" },
        { key: "failed", label: "失败" },
      ];

      elements.statValues = {};
      statConfigs.forEach(({ key, label }) => {
        const box = document.createElement("div");
        box.className = `bhp-stat ${key}`;

        const value = document.createElement("div");
        value.className = "bhp-stat-value";
        value.textContent = "0";

        const labelElement = document.createElement("div");
        labelElement.className = "bhp-stat-label";
        labelElement.textContent = label;

        box.append(value, labelElement);
        elements.statValues[key] = value;
        statsRow.appendChild(box);
      });

      const meta = document.createElement("div");
      meta.className = "bhp-stats-meta";

      const dailyApplyText = document.createElement("div");
      dailyApplyText.id = "daily-apply-info";
      dailyApplyText.textContent = "今日投递：0 / 不限";
      elements.dailyApplyText = dailyApplyText;

      const apiCacheText = document.createElement("div");
      apiCacheText.id = "api-cache-info";
      apiCacheText.textContent = "接口缓存：0 个岗位（用于提前筛选 HR 状态/薪资）";
      elements.apiCacheText = apiCacheText;

      meta.append(dailyApplyText, apiCacheText);
      container.append(header, statsRow, meta);
      return container;
    },

    _createLogger() {
      const log = document.createElement("div");
      log.id = "pro-log";
      log.className =
        this.currentPageType === this.PAGE_TYPES.JOB_LIST
          ? "boss-joblist-log"
          : "boss-chat-log";
      return log;
    },

    applyLogSearchFilter(keyword) {
      const logPanel = elements.log || document.querySelector("#pro-log");
      if (!logPanel) return;
      const query = String(keyword || "").trim();
      const lower = query.toLowerCase();
      const escapeHtml = (value) =>
        String(value)
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;")
          .replace(/"/g, "&quot;");
      let matched = 0;
      let total = 0;
      Array.from(logPanel.querySelectorAll(".log-item")).forEach((item) => {
        const raw = item.dataset.rawText || item.textContent || "";
        if (!item.dataset.rawText) item.dataset.rawText = raw;
        total++;
        if (!query) {
          item.classList.remove("is-search-hidden");
          item.innerHTML = "";
          item.textContent = raw;
          return;
        }
        const idx = raw.toLowerCase().indexOf(lower);
        if (idx < 0) {
          item.classList.add("is-search-hidden");
          return;
        }
        matched++;
        item.classList.remove("is-search-hidden");
        item.innerHTML =
          escapeHtml(raw.slice(0, idx)) +
          "<mark>" +
          escapeHtml(raw.slice(idx, idx + query.length)) +
          "</mark>" +
          escapeHtml(raw.slice(idx + query.length));
      });
      if (elements.logSearchInput) {
        elements.logSearchInput.title = query
          ? `匹配 ${matched} / ${total} 条动态`
          : "搜索实时动态";
      }
    },

    copyLogs() {
      const logPanel = elements.log || document.querySelector("#pro-log");
      if (!logPanel) return;
      const items = Array.from(logPanel.querySelectorAll(".log-item")).filter(
        (el) => !el.classList.contains("is-search-hidden")
      );
      let text = items
        .map((el) => el.dataset.rawText || el.textContent || "")
        .join("\n");
      if (!text && logPanel.classList.contains("is-comments")) {
        text = (logPanel.innerText || "").trim();
      }
      if (!text) {
        if (typeof showNotification === "function") {
          showNotification("暂无可复制的动态", "error");
        }
        return;
      }
      const done = () => {
        if (typeof showNotification === "function") {
          showNotification(`已复制 ${items.length || 1} 条动态`, "success");
        }
      };
      const fallback = () => {
        try {
          const ta = document.createElement("textarea");
          ta.value = text;
          ta.style.position = "fixed";
          ta.style.left = "-9999px";
          document.body.appendChild(ta);
          ta.select();
          document.execCommand("copy");
          ta.remove();
          done();
        } catch (e) {
          if (typeof showNotification === "function") {
            showNotification("复制失败，请手动选择复制", "error");
          }
        }
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done).catch(fallback);
      } else {
        fallback();
      }
    },

    exportLogs() {
      const logPanel = elements.log || document.querySelector("#pro-log");
      if (!logPanel) return false;
      const items = Array.from(logPanel.querySelectorAll(".log-item"));
      let lines = items
        .map((el) => el.dataset.rawText || el.textContent || "")
        .map((line) => String(line).trim())
        .filter(Boolean);
      if (!lines.length && logPanel.classList.contains("is-comments")) {
        const raw = (logPanel.innerText || logPanel.textContent || "").trim();
        if (raw) lines = raw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
      }
      if (!lines.length) {
        if (typeof showNotification === "function") {
          showNotification("暂无可导出的动态", "error");
        }
        return false;
      }
      const now = new Date();
      const pad = (value) => String(value).padStart(2, "0");
      const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(
        now.getDate()
      )}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
      const fileName = `${BRAND.name}-日志-${stamp}.txt`;
      const content =
        "\ufeff" +
        `${BRAND.name} 运行日志\r\n` +
        `导出时间：${now.toLocaleString()}\r\n` +
        `共 ${lines.length} 条动态\r\n` +
        `${"-".repeat(40)}\r\n` +
        `${lines.join("\r\n")}\r\n`;
      let url = "";
      let usedBlob = false;
      try {
        const blob = new Blob([content], {
          type: "text/plain;charset=utf-8",
        });
        url = URL.createObjectURL(blob);
        usedBlob = typeof url === "string" && url.startsWith("blob:");
      } catch (e) {
        url = "";
      }
      if (!url) {
        url = `data:text/plain;charset=utf-8,${encodeURIComponent(content)}`;
      }
      try {
        const link = document.createElement("a");
        link.href = url;
        link.download = fileName;
        link.style.display = "none";
        document.body.appendChild(link);
        link.click();
        if (typeof link.remove === "function") link.remove();
        if (usedBlob && typeof URL.revokeObjectURL === "function") {
          setTimeout(() => {
            try {
              URL.revokeObjectURL(url);
            } catch (e) {
              // 忽略
            }
          }, 1500);
        }
        if (typeof showNotification === "function") {
          showNotification(`已导出 ${lines.length} 条动态`, "success");
        }
        return true;
      } catch (e) {
        if (typeof showNotification === "function") {
          showNotification("导出日志失败，请稍后重试", "error");
        }
        return false;
      }
    },

    toggleLogFocus() {
      const panel =
        elements.panel || document.getElementById("boss-pro-panel");
      if (!panel) return;
      const expanded = panel.classList.toggle("bhp-log-focus");
      if (elements.logExpandBtn) {
        elements.logExpandBtn.textContent = expanded ? "还原" : "放大";
        elements.logExpandBtn.title = expanded ? "还原面板" : "放大动态面板";
      }
      const logPanel = elements.log || document.querySelector("#pro-log");
      if (logPanel) logPanel.scrollTop = logPanel.scrollHeight;
    },

    _createFooter() {
      const footer = document.createElement("div");
      footer.className = "bhp-footer";
      footer.innerHTML = `<span class="bhp-dot"></span><span>${BRAND.copyright} · 本地运行，数据仅保存在浏览器</span>`;
      const linksBtn = document.createElement("button");
      linksBtn.type = "button";
      linksBtn.className = "bhp-footer-links-btn";
      linksBtn.textContent = "友情链接";
      linksBtn.title = "查看 VAH 作品与相关链接";
      linksBtn.addEventListener("click", () => showFriendLinksDialog());
      const updateBtn = document.createElement("button");
      updateBtn.type = "button";
      updateBtn.className = "bhp-footer-links-btn";
      updateBtn.textContent = "检查更新";
      updateBtn.title = "检测最新版本";
      updateBtn.addEventListener("click", () => AutoUpdate.check(true));
      const helpBtn = document.createElement("button");
      helpBtn.type = "button";
      helpBtn.id = "footer-help-btn";
      helpBtn.className = "bhp-footer-links-btn";
      helpBtn.textContent = "帮助与诊断";
      helpBtn.title = "打开帮助中心、诊断与备份";
      helpBtn.addEventListener("click", () => {
        showSettingsDialog();
        setTimeout(() => {
          const tab = document.getElementById("tools-tab");
          if (tab && typeof tab.click === "function") tab.click();
        }, 80);
      });
      footer.append(updateBtn, helpBtn, linksBtn);
      return footer;
    },

    _createTextButton(text, variant, onClick) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `boss-btn bhp-btn bhp-btn-${variant || "primary"}`;
      btn.textContent = text;
      btn.addEventListener("click", onClick);
      return btn;
    },

    _createIconButton(icon, onClick, title) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "bhp-icon-btn";
      btn.innerHTML = icon;
      btn.title = title;

      const isActivationBtn = title === "激活插件";
      const isActivated = state.activation.isActivated;

      if (isActivationBtn && isActivated) {
        btn.disabled = true;
        btn.title = "插件已激活";
        btn.classList.add("is-active");
      }

      if (!(isActivationBtn && isActivated)) {
        btn.addEventListener("click", onClick);
      }

      return btn;
    },

    _makeDraggable(panel) {
      const header = panel.querySelector(".boss-header, .boss-chat-header");
      if (!header) return;

      let isDragging = false;
      let startX = 0;
      let startY = 0;
      let startRect = null;

      header.addEventListener("mousedown", (e) => {
        if (e.target.closest("button")) return;
        isDragging = true;
        startX = e.clientX;
        startY = e.clientY;
        startRect = panel.getBoundingClientRect();
        panel.style.transition = "none";
        panel.style.right = "auto";
        panel.style.left = `${startRect.left}px`;
        panel.style.top = `${startRect.top}px`;
      });

      document.addEventListener("mousemove", (e) => {
        if (!isDragging || !startRect) return;
        const dx = e.clientX - startX;
        const dy = e.clientY - startY;
        const maxLeft = Math.max(8, window.innerWidth - startRect.width - 8);
        const maxTop = Math.max(8, window.innerHeight - 56);
        const nextLeft = Math.max(8, Math.min(startRect.left + dx, maxLeft));
        const nextTop = Math.max(8, Math.min(startRect.top + dy, maxTop));
        panel.style.left = `${nextLeft}px`;
        panel.style.top = `${nextTop}px`;
      });

      document.addEventListener("mouseup", () => {
        if (!isDragging) return;
        isDragging = false;
        startRect = null;
        panel.style.transition =
          "transform 0.35s cubic-bezier(0.4, 0, 0.2, 1), opacity 0.3s ease";
      });
    },

    createMiniIcon() {
      elements.miniIcon = document.createElement("div");
      elements.miniIcon.className = "bhp-mini-icon";
      elements.miniIcon.id = "boss-mini-icon";
      elements.miniIcon.title = "打开海投助手";
      elements.miniIcon.innerHTML = this._logoIcon();

      elements.miniIcon.addEventListener("click", () => {
        state.isMinimized = false;
        elements.panel.style.transform = "translateY(0)";
        elements.panel.style.opacity = "1";
        elements.panel.style.pointerEvents = "auto";
        elements.miniIcon.style.display = "none";
      });

      document.body.appendChild(elements.miniIcon);
    },

    _hexToRgb(hex) {
      hex = hex.replace("#", "");
      const r = parseInt(hex.substring(0, 2), 16);
      const g = parseInt(hex.substring(2, 4), 16);
      const b = parseInt(hex.substring(4, 6), 16);
      return `${r}, ${g}, ${b}`;
    },
  };

  const settings = {
    useAutoSendResume: JSON.parse(
      localStorage.getItem("useAutoSendResume") || "false"
    ),
    actionDelays: {
      click: parseInt(localStorage.getItem("clickDelay") || "130"),
    },
    ai: loadAISettingsFromStorage(),

    autoReply: JSON.parse(localStorage.getItem("autoReply") || "false"),

    dynamicGreeting: JSON.parse(localStorage.getItem("dynamicGreeting") || "true"),
    autoResumeOnMention: JSON.parse(
      localStorage.getItem("autoResumeOnMention") || "true"
    ),
    dedupeCompanies: JSON.parse(localStorage.getItem("dedupeCompanies") || "true"),
    humanizeMode: JSON.parse(localStorage.getItem("humanizeMode") || "true"),
    officialExperience: localStorage.getItem("officialExperience") || "不限",
    officialEducation: localStorage.getItem("officialEducation") || "不限",

    useAutoSendImageResume: JSON.parse(
      localStorage.getItem("useAutoSendImageResume") || "false"
    ),
    imageResumeData: localStorage.getItem("imageResumeData") || null,

    communicationMode: localStorage.getItem("communicationMode") || "new-only",
    activeHours: localStorage.getItem("activeHours") || "",
    dailyStartTime: (() => {
      const stored = localStorage.getItem("dailyStartTime");
      const raw = stored !== null ? stored : (() => {
        const legacy = localStorage.getItem("scheduledStartAt") || "";
        const match = /[T ](\d{2}):(\d{2})/.exec(legacy);
        return match ? `${match[1]}:${match[2]}` : "";
      })();
      const parsed = parseDailyStartTime(raw);
      return parsed == null ? "" : formatDailyStartTime(parsed);
    })(),
    deliveryWeekdays: normalizeDeliveryWeekdays(
      localStorage.getItem("deliveryWeekdays") || "[]"
    ),
    autoShutdownEnabled: localStorage.getItem("autoShutdownEnabled") === "true",
    autoShutdownDelaySec: (() => {
      const value = parseInt(
        localStorage.getItem("autoShutdownDelaySec") || "60",
        10
      );
      return Number.isFinite(value) && value >= 0 && value <= 3600 ? value : 60;
    })(),
    shutdownHelperToken: localStorage.getItem("shutdownHelperToken") || "",
    autoFollowUpEnabled: localStorage.getItem("autoFollowUpEnabled") !== "false",
    followUpDays: (() => {
      const value = parseInt(localStorage.getItem("followUpDays") || "3", 10);
      return Number.isFinite(value) && value >= 1 && value <= 30 ? value : 3;
    })(),
    followUpMessage: localStorage.getItem("followUpMessage") || "",
    followUpMaxPerDay: (() => {
      const value = parseInt(localStorage.getItem("followUpMaxPerDay") || "20", 10);
      return Number.isFinite(value) && value >= 0 && value <= 200 ? value : 20;
    })(),
    desktopNotify: localStorage.getItem("desktopNotify") !== "false",
    autoTakeoverOnKeyMessage:
      localStorage.getItem("autoTakeoverOnKeyMessage") !== "false",

    recruiterActivityStatus: JSON.parse(
      localStorage.getItem("recruiterActivityStatus") || '["不限"]'
    ),

    excludeHeadhunters: JSON.parse(
      localStorage.getItem("excludeHeadhunters") || "false"
    ),

    dailyApplyLimit: (() => {
      const value = parseInt(
        localStorage.getItem("dailyApplyLimit") || "100",
        10
      );
      return Number.isFinite(value) && value >= 0 ? value : 100;
    })(),

    randomDelayEnabled:
      localStorage.getItem("randomDelayEnabled") !== "false",
    randomDelayMin: (() => {
      const value = parseFloat(
        localStorage.getItem("randomDelayMin") || "3"
      );
      return Number.isFinite(value) && value >= 0 ? value : 3;
    })(),
    randomDelayMax: (() => {
      const value = parseFloat(
        localStorage.getItem("randomDelayMax") || "6"
      );
      return Number.isFinite(value) && value >= 0 ? value : 6;
    })(),
  };

  function saveSettings() {
    localStorage.setItem(
      "useAutoSendResume",
      settings.useAutoSendResume.toString()
    );
    localStorage.setItem("clickDelay", settings.actionDelays.click.toString());
    localStorage.setItem("aiRole", settings.ai.role);
    localStorage.setItem("aiProvider", settings.ai.provider || "custom");
    localStorage.setItem("aiBaseUrl", settings.ai.baseUrl || "");
    localStorage.setItem("aiApiKey", settings.ai.apiKey || "");
    localStorage.setItem("aiModel", settings.ai.model || "");
    localStorage.setItem(
      "aiTemperature",
      settings.ai.temperature === null ||
        settings.ai.temperature === undefined
        ? ""
        : String(settings.ai.temperature)
    );
    localStorage.setItem("aiMaxTokens", String(settings.ai.maxTokens || 512));

    localStorage.setItem("autoReply", settings.autoReply.toString());
    localStorage.setItem("dynamicGreeting", String(!!settings.dynamicGreeting));
    localStorage.setItem(
      "autoResumeOnMention",
      String(!!settings.autoResumeOnMention)
    );
    localStorage.setItem("dedupeCompanies", String(!!settings.dedupeCompanies));
    localStorage.setItem("humanizeMode", String(!!settings.humanizeMode));
    localStorage.setItem(
      "officialExperience",
      settings.officialExperience || "不限"
    );
    localStorage.setItem(
      "officialEducation",
      settings.officialEducation || "不限"
    );

    localStorage.setItem(
      "useAutoSendImageResume",
      settings.useAutoSendImageResume.toString()
    );

    if (settings.imageResumes) {
      localStorage.setItem(
        "imageResumes",
        JSON.stringify(settings.imageResumes)
      );
    }

    if (settings.imageResumeData) {
      localStorage.setItem("imageResumeData", settings.imageResumeData);
    } else {
      localStorage.removeItem("imageResumeData");
    }

    localStorage.setItem(
      "recruiterActivityStatus",
      JSON.stringify(settings.recruiterActivityStatus)
    );
    localStorage.setItem("desktopNotify", String(settings.desktopNotify !== false));
    localStorage.setItem(
      "autoTakeoverOnKeyMessage",
      String(settings.autoTakeoverOnKeyMessage !== false)
    );

    localStorage.setItem(
      "excludeHeadhunters",
      settings.excludeHeadhunters.toString()
    );

    localStorage.setItem(
      "dailyApplyLimit",
      String(settings.dailyApplyLimit || 0)
    );
    localStorage.setItem(
      "randomDelayEnabled",
      String(!!settings.randomDelayEnabled)
    );
    localStorage.setItem(
      "randomDelayMin",
      String(settings.randomDelayMin ?? 0)
    );
    localStorage.setItem(
      "randomDelayMax",
      String(settings.randomDelayMax ?? 0)
    );
    localStorage.setItem("activeHours", settings.activeHours || "");
    const normalizedDailyStart = parseDailyStartTime(settings.dailyStartTime);
    const dailyStartValue =
      normalizedDailyStart == null ? "" : formatDailyStartTime(normalizedDailyStart);
    settings.dailyStartTime = dailyStartValue;
    settings.deliveryWeekdays = normalizeDeliveryWeekdays(settings.deliveryWeekdays);
    localStorage.setItem("dailyStartTime", dailyStartValue);
    localStorage.setItem(
      "deliveryWeekdays",
      JSON.stringify(settings.deliveryWeekdays)
    );
    localStorage.setItem(
      "autoShutdownEnabled",
      String(!!settings.autoShutdownEnabled)
    );
    const shutdownDelayValue = parseInt(settings.autoShutdownDelaySec, 10);
    localStorage.setItem(
      "autoShutdownDelaySec",
      String(
        Number.isFinite(shutdownDelayValue)
          ? Math.min(3600, Math.max(0, shutdownDelayValue))
          : 60
      )
    );
    localStorage.setItem(
      "shutdownHelperToken",
      String(settings.shutdownHelperToken || "").trim()
    );
    localStorage.setItem(
      "autoFollowUpEnabled",
      String(settings.autoFollowUpEnabled !== false)
    );
    const followUpDaysSave = parseInt(settings.followUpDays, 10);
    localStorage.setItem(
      "followUpDays",
      String(Number.isFinite(followUpDaysSave) && followUpDaysSave >= 1 && followUpDaysSave <= 30 ? followUpDaysSave : 3)
    );
    localStorage.setItem("followUpMessage", String(settings.followUpMessage || "").trim());
    const followUpMaxSave = parseInt(settings.followUpMaxPerDay, 10);
    localStorage.setItem(
      "followUpMaxPerDay",
      String(Number.isFinite(followUpMaxSave) && followUpMaxSave >= 0 && followUpMaxSave <= 200 ? followUpMaxSave : 20)
    );

    if (state.settings) {
      Object.assign(state.settings, settings);
    }
  }

  function ensureModalBackdrop() {
    let backdrop = document.getElementById("boss-modal-backdrop");
    if (!backdrop) {
      backdrop = document.createElement("div");
      backdrop.id = "boss-modal-backdrop";
      backdrop.className = "bhp-modal-backdrop";
      backdrop.addEventListener("click", () => {
        document.querySelectorAll(".bhp-modal").forEach((modal) => {
          if (modal.style.display !== "none") {
            closeDialog(modal);
          }
        });
      });
      document.body.appendChild(backdrop);

      document.addEventListener("keydown", (e) => {
        if (e.key !== "Escape") return;
        document.querySelectorAll(".bhp-modal").forEach((modal) => {
          if (modal.style.display !== "none") {
            closeDialog(modal);
          }
        });
      });
    }
    return backdrop;
  }

  function openDialog(dialog) {
    const backdrop = ensureModalBackdrop();
    document
      .querySelectorAll("#recruiter-status-select.open")
      .forEach((el) => el.classList.remove("open"));
    document.querySelectorAll(".bhp-modal").forEach((modal) => {
      if (modal !== dialog && modal.style.display !== "none") {
        closeDialog(modal);
      }
    });
    backdrop.classList.add("active");
    dialog.style.display = "flex";
    setTimeout(() => dialog.classList.add("active"), 10);
  }

  function closeDialog(dialogOrId) {
    const dialog =
      typeof dialogOrId === "string"
        ? document.getElementById(dialogOrId)
        : dialogOrId;
    if (!dialog) return;
    dialog.classList.remove("active");
    dialog.style.display = "none";
    const stillOpen = Array.from(
      document.querySelectorAll(".bhp-modal")
    ).some((modal) => modal.style.display !== "none");
    if (!stillOpen) {
      const backdrop = document.getElementById("boss-modal-backdrop");
      if (backdrop) backdrop.classList.remove("active");
    }
  }

  function createDialogHeader(title, dialogId = "boss-settings-dialog", subtitle = "") {
    const header = document.createElement("div");
    header.className = "bhp-modal-header";

    const textWrap = document.createElement("div");
    const titleElement = document.createElement("h2");
    titleElement.textContent = title;
    textWrap.appendChild(titleElement);

    if (subtitle) {
      const subtitleElement = document.createElement("p");
      subtitleElement.textContent = subtitle;
      textWrap.appendChild(subtitleElement);
    }

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "bhp-modal-close";
    closeBtn.title = "关闭";
    closeBtn.innerHTML = "✕";
    closeBtn.addEventListener("click", () => closeDialog(dialogId));

    header.append(textWrap, closeBtn);
    return header;
  }

  function createSettingItem(title, description, controlGetter) {
    const settingItem = document.createElement("div");
    settingItem.className = "setting-item";

    const descriptionContainer = document.createElement("div");
    descriptionContainer.className = "setting-item-head";

    const textContainer = document.createElement("div");
    textContainer.className = "setting-item-text";

    const titleElement = document.createElement("h4");
    titleElement.className = "setting-item-title";
    titleElement.textContent = title;

    const descElement = document.createElement("p");
    descElement.className = "setting-item-desc";
    descElement.textContent = description;

    textContainer.append(titleElement, descElement);
    descriptionContainer.append(textContainer);
    settingItem.append(descriptionContainer);

    settingItem.addEventListener("click", (e) => {
      if (
        e.target.closest(
          "button, a, input, select, textarea, .toggle-switch, .select-header, .select-options, .bhp-greetings-list"
        )
      ) {
        return;
      }
      const control = controlGetter();
      if (control && typeof control.focus === "function") {
        control.focus();
      }
    });

    return {
      settingItem,
      descriptionContainer,
    };
  }

  function createToggleSwitch(
    id,
    isChecked,
    onChange,
    requiresActivation = false
  ) {
    const container = document.createElement("div");
    container.className = "toggle-container";

    const switchContainer = document.createElement("div");
    switchContainer.className = "toggle-switch";

    const isDisabled = requiresActivation && !state.activation.isActivated;
    if (isDisabled) {
      switchContainer.classList.add("is-disabled");
    }

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.id = `toggle-${id}`;
    checkbox.checked = !!isChecked;
    checkbox._bhpLast = checkbox.checked;

    const slider = document.createElement("span");
    slider.className = "toggle-slider";

    const syncVisual = () => {
      switchContainer.classList.toggle("is-on", checkbox.checked);
      checkbox._bhpLast = checkbox.checked;
    };
    syncVisual();

    const apply = (next) => {
      if (isDisabled) {
        checkbox.checked = checkbox._bhpLast;
        syncVisual();
        showActivationDialog();
        return;
      }

      const previous = checkbox._bhpLast;
      checkbox.checked = next;

      let allowChange = true;
      if (onChange) {
        allowChange = onChange(next) !== false;
      }
      if (!allowChange) {
        checkbox.checked = previous;
      }
      syncVisual();
    };

    checkbox.addEventListener("change", () => {
      apply(checkbox.checked);
    });

    switchContainer.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (isDisabled) {
        showActivationDialog();
        return;
      }
      apply(!checkbox.checked);
    });

    switchContainer.append(checkbox, slider);
    container.append(switchContainer);
    return container;
  }

  function syncToggleVisuals() {
    document
      .querySelectorAll(
        "#boss-settings-dialog .toggle-switch, #boss-pro-panel .toggle-switch"
      )
      .forEach((switchEl) => {
        const input = switchEl.querySelector('input[type="checkbox"]');
        if (!input) return;
        switchEl.classList.toggle("is-on", input.checked);
        input._bhpLast = input.checked;
      });
  }

  function createTextButton(text, variant = "primary", onClick) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = text;
    button.className = `bhp-btn bhp-btn-${variant}`;
    if (onClick) {
      button.addEventListener("click", onClick);
    }
    return button;
  }

  function setActiveTab(tab, panel) {
    const dialog = document.getElementById("boss-settings-dialog") || document;
    dialog
      .querySelectorAll(".settings-tab")
      .forEach((t) => t.classList.remove("active"));

    dialog.querySelectorAll(".bhp-tab-panel").forEach((target) => {
      target.style.display = "none";
    });

    tab.classList.add("active");
    if (panel) {
      panel.style.display = "block";
      panel.scrollTop = 0;
    }
  }

  function showNotification(message, type = "success") {
    let stack = document.querySelector(".bhp-toast-stack");
    if (!stack) {
      stack = document.createElement("div");
      stack.className = "bhp-toast-stack";
      document.body.appendChild(stack);
    }

    const variant =
      type === "error" ? "error" : type === "info" ? "info" : "success";
    const toast = document.createElement("div");
    toast.className = `bhp-toast bhp-toast-${variant}`;

    const icon = document.createElement("span");
    icon.className = "bhp-toast-icon";
    icon.textContent = variant === "error" ? "!" : variant === "info" ? "i" : "✓";

    const text = document.createElement("span");
    text.textContent = String(message ?? "");

    toast.append(icon, text);
    stack.appendChild(toast);
    while (stack.childElementCount > 3) {
      stack.firstElementChild.remove();
    }

    requestAnimationFrame(() => toast.classList.add("show"));
    setTimeout(() => {
      toast.classList.remove("show");
      setTimeout(() => toast.remove(), 250);
    }, 2400);
  }

  const AUTO_UPDATE = {
    META_URL: "https://raw.githubusercontent.com/VAHua/zhilian-haitou/main/zhilian-haitou.meta.js",
    DOWNLOAD_URL: "https://raw.githubusercontent.com/VAHua/zhilian-haitou/main/zhilian-haitou.user.js",
    HOMEPAGE_URL: "https://github.com/VAHua/zhilian-haitou",
    CHECK_INTERVAL: 30 * 60 * 1000,
    DISMISS_KEY: "vah_update_dismissed_version",
    SCRIPT_CAT_URL:
      "https://scriptcat.org/zh-CN/script-show-page/9670",
  };

  const AutoUpdate = {
    available: null,
    checking: false,
    notifiedVersion: "",
    timer: null,

    start() {
      setTimeout(() => this.check(false), 1800);
      if (this.timer) clearInterval(this.timer);
      this.timer = setInterval(() => this.check(false), AUTO_UPDATE.CHECK_INTERVAL);
    },

    parseMeta(text) {
      const raw = String(text || "");
      const versionMatch = raw.match(/\/\/\s*@version\s+([0-9A-Za-z._-]+)/);
      const downloadMatch = raw.match(/\/\/\s*@downloadURL\s+(https?:\/\/\S+)/);
      return {
        version: versionMatch ? versionMatch[1].trim() : "",
        downloadUrl: downloadMatch ? downloadMatch[1].trim() : AUTO_UPDATE.DOWNLOAD_URL,
      };
    },

    compareVersions(a, b) {
      const left = String(a || "")
        .replace(/^v/i, "")
        .split(/[._-]/)
        .map((part) => parseInt(part, 10) || 0);
      const right = String(b || "")
        .replace(/^v/i, "")
        .split(/[._-]/)
        .map((part) => parseInt(part, 10) || 0);
      const len = Math.max(left.length, right.length);
      for (let i = 0; i < len; i++) {
        const l = left[i] || 0;
        const r = right[i] || 0;
        if (l > r) return 1;
        if (l < r) return -1;
      }
      return 0;
    },

    fetchText(url) {
      const separator = url.includes("?") ? "&" : "?";
      const requestUrl = `${url}${separator}_ts=${Date.now()}`;
      return new Promise((resolve, reject) => {
        if (typeof GM_xmlhttpRequest === "function") {
          GM_xmlhttpRequest({
            method: "GET",
            url: requestUrl,
            headers: {
              Accept: "text/plain, */*",
              "Cache-Control": "no-cache",
            },
            timeout: 12000,
            onload: (response) => {
              if (response.status >= 200 && response.status < 300) {
                resolve(response.responseText || "");
              } else {
                reject(new Error(`HTTP ${response.status}`));
              }
            },
            onerror: () => reject(new Error("网络请求失败")),
            ontimeout: () => reject(new Error("请求超时")),
          });
          return;
        }
        fetch(requestUrl, { cache: "no-store" })
          .then((response) => {
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            return response.text();
          })
          .then(resolve)
          .catch(reject);
      });
    },

    async check(manual = false) {
      if (this.checking) return;
      this.checking = true;
      const badge = document.querySelector("#boss-pro-panel .bhp-brand-ver");
      if (manual && badge) {
        badge.textContent = "检测中...";
        badge.classList.remove("has-update");
        badge.title = "正在检测更新...";
      }
      try {
        const text = await this.fetchText(AUTO_UPDATE.META_URL);
        const meta = this.parseMeta(text);
        if (!meta.version) throw new Error("未找到 @version");
        const hasUpdate = this.compareVersions(meta.version, BRAND.version) > 0;
        this.available = hasUpdate
          ? {
              version: meta.version,
              downloadUrl: meta.downloadUrl || AUTO_UPDATE.DOWNLOAD_URL,
            }
          : null;
        if (hasUpdate && typeof ForceGate !== "undefined" && ForceGate.started) {
          ForceGate.block("update", this.available);
        }
        if (hasUpdate) {
          if (manual) {
            try {
              localStorage.removeItem(AUTO_UPDATE.DISMISS_KEY);
            } catch (e) {
              // 忽略存储异常
            }
          }
          this.showBanner(this.available, manual);
          if (manual) {
            showNotification(`发现新版本 v${meta.version}`, "info");
          }
        } else {
          this.hideBanner();
          this.restoreBadge();
          if (manual) {
            showNotification(`当前已是最新版本 v${BRAND.version}`, "success");
          }
        }
      } catch (error) {
        this.restoreBadge();
        if (manual) {
          showNotification("检测更新失败，请检查网络后重试", "error");
        }
      } finally {
        this.checking = false;
      }
    },

    ensureBanner() {
      let banner = document.getElementById("bhp-update-banner");
      if (banner) return banner;
      banner = document.createElement("div");
      banner.id = "bhp-update-banner";
      banner.className = "bhp-update-banner is-hidden";
      banner.innerHTML = `
        <div class="bhp-update-banner-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/></svg>
        </div>
        <div class="bhp-update-banner-text">
          <div class="bhp-update-banner-title">发现新版本 <span class="bhp-update-version"></span></div>
          <div class="bhp-update-banner-desc"></div>
        </div>
        <div class="bhp-update-banner-actions">
          <button type="button" class="bhp-update-btn">前往更新</button>
          <button type="button" class="bhp-update-dismiss" title="忽略此版本">忽略</button>
        </div>
      `;
      banner.querySelector(".bhp-update-btn").addEventListener("click", () => {
        if (this.available) this.openDownload(this.available.downloadUrl);
      });
      banner.querySelector(".bhp-update-dismiss").addEventListener("click", () => {
        if (this.available) this.dismiss(this.available.version);
      });
      return banner;
    },

    getDismissedVersion() {
      try {
        return localStorage.getItem(AUTO_UPDATE.DISMISS_KEY) || "";
      } catch (e) {
        return "";
      }
    },

    dismiss(version) {
      try {
        localStorage.setItem(AUTO_UPDATE.DISMISS_KEY, String(version || ""));
      } catch (e) {
        // 忽略存储异常
      }
      this.hideBanner();
      this.restoreBadge();
    },

    showBanner(info, force = false) {
      const panel = document.getElementById("boss-pro-panel");
      if (!panel || !info) return;
      const banner = this.ensureBanner();
      const dismissed = this.getDismissedVersion() === info.version;
      if (!force && dismissed) {
        banner.classList.add("is-hidden");
        this.restoreBadge();
        return;
      }
      banner.querySelector(".bhp-update-version").textContent = `v${info.version}`;
      banner.querySelector(".bhp-update-banner-desc").textContent =
        `当前 v${BRAND.version} · 发现新版本 v${info.version}，点击「前往更新」打开 ScriptCat 更新页`;
      banner.classList.remove("is-hidden");
      const header = panel.querySelector(".bhp-panel-top");
      if (header && header.parentElement === panel) {
        if (banner.parentElement !== panel || header.nextElementSibling !== banner) {
          header.insertAdjacentElement("afterend", banner);
        }
      } else if (banner.parentElement !== panel) {
        panel.insertBefore(banner, panel.firstChild);
      }
      this.restoreBadge();
      if (!force && this.notifiedVersion !== info.version) {
        this.notifiedVersion = info.version;
        setTimeout(() => {
          showNotification(
            `发现新版本 v${info.version}，点击面板顶部「前往更新」打开 ScriptCat 完成更新`,
            "info"
          );
        }, 700);
      }
    },

    hideBanner() {
      const banner = document.getElementById("bhp-update-banner");
      if (banner) banner.classList.add("is-hidden");
    },

    syncBanner() {
      // 面板重新创建后恢复更新提示
      if (this.available) {
        this.showBanner(this.available, false);
      }
      this.restoreBadge();
    },

    restoreBadge() {
      const badge = document.querySelector("#boss-pro-panel .bhp-brand-ver");
      if (!badge) return;
      badge.textContent = `v${BRAND.version}`;
      const hasUpdate = !!(this.available && this.getDismissedVersion() !== this.available.version);
      badge.classList.toggle("has-update", hasUpdate);
      badge.title = hasUpdate
        ? `发现新版本 v${this.available.version}，点击检查更新`
        : "点击检查更新";
    },

    openDownload() {
      const target =
        AUTO_UPDATE.SCRIPT_CAT_URL || AUTO_UPDATE.HOMEPAGE_URL || AUTO_UPDATE.DOWNLOAD_URL;
      try {
        if (typeof GM_openInTab === "function") {
          GM_openInTab(target, { active: true, insert: true, setParent: true });
          return;
        }
      } catch (e) {
        // 回退到 window.open
      }
      try {
        const opened = window.open(target, "_blank", "noopener,noreferrer");
        if (!opened) window.location.href = target;
      } catch (e) {
        window.location.href = target;
      }
    },
  };

  const ForceGate = {
    started: false,
    blocked: true,
    reason: "checking",
    available: null,
    checking: false,
    timer: null,
    overlay: null,
    titleEl: null,
    descEl: null,
    versionEl: null,
    primaryBtn: null,
    retryBtn: null,
    message: "",

    async start() {
      if (this.started) return this.blocked;
      this.started = true;
      this.showBlocking("checking");
      if (this.timer) clearInterval(this.timer);
      this.timer = setInterval(() => this.runCheck("timer"), 5 * 60 * 1000);
      window.addEventListener("online", () => this.runCheck("online"));
      window.addEventListener("offline", () => {
        this.block("offline", null, "网络连接已断开，请连接网络后重试。");
      });
      await this.runCheck("startup");
      return this.blocked;
    },

    isBlocked() {
      return !!this.blocked;
    },

    async runCheck(source = "manual") {
      if (this.checking) return this.blocked;
      this.checking = true;
      if (this.reason === "checking" || source === "manual") {
        this.showBlocking("checking");
      }
      try {
        if (typeof navigator !== "undefined" && navigator.onLine === false) {
          const err = new Error("offline");
          err.code = "offline";
          throw err;
        }
        const text = await AutoUpdate.fetchText(AUTO_UPDATE.META_URL);
        const meta = AutoUpdate.parseMeta(text);
        if (!meta.version) throw new Error("未找到版本信息");
        const hasUpdate = AutoUpdate.compareVersions(meta.version, BRAND.version) > 0;
        if (hasUpdate) {
          this.available = {
            version: meta.version,
            downloadUrl: meta.downloadUrl || AUTO_UPDATE.DOWNLOAD_URL,
          };
          try {
            AutoUpdate.available = this.available;
          } catch (e) {
            // ignore
          }
          this.block("update", this.available);
        } else {
          this.available = null;
          this.unblock();
        }
      } catch (error) {
        const offline =
          (typeof navigator !== "undefined" && navigator.onLine === false) ||
          (error && error.code === "offline");
        const timeout =
          !offline &&
          /超时|timeout|timed\s*out|abort/i.test(
            String(
              (error && (error.code || error.message || error.error)) || error || ""
            )
          );
        this.block(
          offline ? "offline" : timeout ? "timeout" : "network",
          null,
          offline
            ? "未检测到可用网络连接，请连接网络后点击重试。"
            : timeout
            ? "检查运行环境超时：验证与更新服务位于海外，国内网络可能无法直接访问。\n请开启可访问国外网络的代理 / VPN（或切换网络）后点击「重新检测」。"
            : "网络连接异常，无法完成检查，请检查网络后点击重试。\n如已联网仍无法通过，请尝试开启可访问国外网络的代理 / VPN 后重试。"
        );
      } finally {
        this.checking = false;
      }
      return this.blocked;
    },

    block(reason, info, message) {
      this.blocked = true;
      this.reason = reason || "network";
      if (info) this.available = info;
      this.message = message || "";
      this.stopRunning();
      this.showBlocking(this.reason);
    },

    unblock() {
      this.blocked = false;
      this.reason = "ok";
      this.message = "";
      if (this.overlay) this.overlay.style.display = "none";
      try {
        document.documentElement.style.overflow = "";
      } catch (e) {
        // ignore
      }
    },

    stopRunning() {
      try {
        if (state.isRunning) {
          state.isRunning = false;
          state.currentIndex = 0;
          if (typeof Core !== "undefined" && Core.messageObserver) {
            try {
              Core.messageObserver.disconnect();
            } catch (e) {
              // ignore
            }
            Core.messageObserver = null;
          }
          if (
            typeof TaskQueue !== "undefined" &&
            TaskQueue.isManaged &&
            TaskQueue.isManaged()
          ) {
            try {
              TaskQueue.syncStats();
            } catch (e) {
              // ignore
            }
          }
          if (typeof updateRunControlButton === "function") {
            updateRunControlButton();
          }
          if (typeof updateDailyApplyDisplay === "function") {
            updateDailyApplyDisplay();
          }
          if (typeof updateRunStatus === "function") {
            updateRunStatus();
          }
        }
      } catch (e) {
        // ignore
      }
    },

    ensureOverlay() {
      let overlay = document.getElementById("vah-force-gate");
      if (overlay) {
        this.overlay = overlay;
        this.titleEl = overlay.__titleEl;
        this.descEl = overlay.__descEl;
        this.versionEl = overlay.__versionEl;
        this.primaryBtn = overlay.__primaryBtn;
        this.retryBtn = overlay.__retryBtn;
        return overlay;
      }
      overlay = document.createElement("div");
      overlay.id = "vah-force-gate";
      overlay.style.cssText =
        "position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;padding:24px;box-sizing:border-box;background:rgba(8,16,26,0.78);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);";
      const card = document.createElement("div");
      card.style.cssText =
        "width:min(420px,100%);box-sizing:border-box;padding:26px 24px;border-radius:22px;background:linear-gradient(145deg,rgba(38,52,66,0.98),rgba(20,30,42,0.98));border:1px solid rgba(255,255,255,0.14);box-shadow:0 24px 60px rgba(0,0,0,0.45);color:#f4f8fb;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;text-align:center;";
      const title = document.createElement("div");
      title.style.cssText = "font-size:20px;font-weight:700;line-height:1.4;margin-bottom:10px;";
      const desc = document.createElement("div");
      desc.style.cssText =
        "font-size:13px;line-height:1.7;color:rgba(232,242,250,0.82);white-space:pre-wrap;";
      const version = document.createElement("div");
      version.style.cssText =
        "font-size:11.5px;line-height:1.6;margin-top:8px;color:rgba(232,242,250,0.55);";
      const actions = document.createElement("div");
      actions.style.cssText = "display:flex;gap:10px;margin-top:18px;";
      const primary = document.createElement("button");
      primary.type = "button";
      primary.id = "vah-force-gate-primary";
      primary.style.cssText =
        "flex:1;border:0;border-radius:12px;padding:11px 16px;font-size:14px;font-weight:600;cursor:pointer;background:linear-gradient(135deg,#4f8cff,#2f6fe4);color:#fff;";
      const retry = document.createElement("button");
      retry.type = "button";
      retry.id = "vah-force-gate-retry";
      retry.style.cssText =
        "flex:1;border:1px solid rgba(255,255,255,0.18);border-radius:12px;padding:11px 16px;font-size:14px;font-weight:600;cursor:pointer;background:rgba(255,255,255,0.08);color:#e8f2fa;";
      primary.addEventListener("click", () => {
        if (this.reason === "update" && this.available) {
          AutoUpdate.openDownload(this.available.downloadUrl);
        } else {
          this.runCheck("manual");
        }
      });
      retry.addEventListener("click", () => this.runCheck("manual"));
      actions.append(primary, retry);
      card.append(title, desc, version, actions);
      overlay.append(card);
      overlay.__titleEl = title;
      overlay.__descEl = desc;
      overlay.__versionEl = version;
      overlay.__primaryBtn = primary;
      overlay.__retryBtn = retry;
      (document.body || document.documentElement).appendChild(overlay);
      this.overlay = overlay;
      this.titleEl = title;
      this.descEl = desc;
      this.versionEl = version;
      this.primaryBtn = primary;
      this.retryBtn = retry;
      return overlay;
    },

    showBlocking(reason) {
      this.ensureOverlay();
      const overlay = this.overlay;
      if (!overlay) return;
      if (reason === "checking") {
        this.titleEl.textContent = "正在检查运行环境";
        this.descEl.textContent = "请稍候...";
        this.versionEl.textContent = `当前版本 v${BRAND.version}`;
        this.primaryBtn.style.display = "none";
        this.retryBtn.style.display = "none";
      } else if (reason === "update") {
        const info = this.available || {};
        this.titleEl.textContent = "发现新版本";
        this.descEl.textContent = `当前版本 v${BRAND.version} 需要更新至 v${
          info.version || "最新版本"
        } 后继续使用。\n点击「前往更新」打开 ScriptCat 页面，点击页面上的「安装脚本 / 更新脚本」按钮完成更新后刷新本页。`;
        this.versionEl.textContent = `最新版本 v${
          info.version || "-"
        } · 当前版本 v${BRAND.version}`;
        this.primaryBtn.style.display = "";
        this.retryBtn.style.display = "none";
        this.primaryBtn.textContent = "前往更新";
      } else {
        this.titleEl.textContent =
          reason === "offline"
            ? "网络连接不可用"
            : reason === "timeout"
            ? "环境检查超时"
            : "网络连接异常";
        this.descEl.textContent = this.message || "请检查网络连接后重试。";
        this.versionEl.textContent =
          reason === "timeout"
            ? "验证服务位于海外，建议开启代理 / VPN 后重试"
            : "请确保设备已连接到互联网；必要时开启代理 / VPN";
        this.primaryBtn.style.display = "none";
        this.retryBtn.style.display = "";
        this.retryBtn.textContent = "重新检测";
      }
      overlay.style.display = "flex";
      try {
        const body = document.body || document.documentElement;
        if (body && overlay.parentNode !== body) body.appendChild(overlay);
        document.documentElement.style.overflow = "hidden";
      } catch (e) {
        // ignore
      }
    },
  };


  function createSettingsDialog() {
    const dialog = document.createElement("div");
    dialog.id = "boss-settings-dialog";
    dialog.className = "bhp-modal";

    const dialogHeader = createDialogHeader(
      "控制中心",
      "boss-settings-dialog",
      "AI 简历 · 智能沟通 · 投递数据"
    );

    const dialogContent = document.createElement("div");
    dialogContent.className = "bhp-modal-body";

    const tabsContainer = document.createElement("div");
    tabsContainer.className = "bhp-tabs";

    const aiTab = document.createElement("button");
    aiTab.type = "button";
    aiTab.textContent = "AI 与简历";
    aiTab.className = "settings-tab active";

    const advancedTab = document.createElement("button");
    advancedTab.type = "button";
    advancedTab.textContent = "高级策略";
    advancedTab.className = "settings-tab";

    const analyticsTab = document.createElement("button");
    analyticsTab.type = "button";
    analyticsTab.textContent = "投递数据";
    analyticsTab.className = "settings-tab";

    const toolsTab = document.createElement("button");
    toolsTab.type = "button";
    toolsTab.id = "tools-tab";
    toolsTab.textContent = "数据与帮助";
    toolsTab.className = "settings-tab";

    tabsContainer.append(aiTab, advancedTab, analyticsTab, toolsTab);

    const aiSettingsPanel = document.createElement("div");
    aiSettingsPanel.id = "ai-settings-panel";
    aiSettingsPanel.className = "bhp-tab-panel";

    // ---------- 聊天设置 ----------
    // 简历中心（VIP）
    const resumeSetting = createSettingItem(
      "简历中心（VIP）",
      "上传 PDF / Word / TXT 简历，AI 自动分析核心技能、工作经验与教育背景，用于生成个性化开场白与回复",
      () => document.getElementById("resume-upload-btn")
    ).settingItem;

    const resumeCenter = document.createElement("div");
    resumeCenter.id = "resume-center";
    resumeCenter.className = "bhp-resume-center";

    const resumeToolbar = document.createElement("div");
    resumeToolbar.className = "bhp-resume-toolbar";
    const resumeUploadBtn = document.createElement("button");
    resumeUploadBtn.type = "button";
    resumeUploadBtn.id = "resume-upload-btn";
    resumeUploadBtn.className = "bhp-btn bhp-btn-soft bhp-btn-sm";
    resumeUploadBtn.textContent = "+ 上传简历";
    const resumeFileInfo = document.createElement("span");
    resumeFileInfo.id = "resume-upload-status";
    resumeFileInfo.className = "bhp-resume-file-info";
    resumeFileInfo.textContent = `支持 PDF / Word（.doc/.docx）/ TXT，最多 ${MAX_RESUME_COUNT} 份`;
    const resumeFileInput = document.createElement("input");
    resumeFileInput.type = "file";
    resumeFileInput.id = "resume-file-input";
    resumeFileInput.accept = ".pdf,.doc,.docx,.txt";
    resumeFileInput.style.display = "none";
    resumeToolbar.append(resumeUploadBtn, resumeFileInfo, resumeFileInput);

    const resumeListEl = document.createElement("div");
    resumeListEl.id = "resume-library-list";
    resumeListEl.className = "bhp-resume-library";

    const resumeAnalysisBox = document.createElement("div");
    resumeAnalysisBox.id = "resume-analysis-box";
    resumeAnalysisBox.className = "bhp-resume-analysis";

    resumeCenter.append(resumeToolbar, resumeListEl, resumeAnalysisBox);
    resumeSetting.append(resumeCenter);

    if (!state.activation.isActivated) {
      resumeUploadBtn.disabled = true;
      resumeUploadBtn.classList.add("is-locked");
      resumeUploadBtn.title = "激活 VIP 后可上传简历";
    }
    resumeUploadBtn.addEventListener("click", () => {
      if (!state.activation.isActivated) {
        showActivationDialog();
        return;
      }
      resumeFileInput.click();
    });
    resumeFileInput.addEventListener("change", async (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      await handleResumeUpload(file);
      resumeFileInput.value = "";
    });
    aiSettingsPanel.append(resumeSetting);

    const aiApiSetting = createSettingItem(
      "AI 模型接口（VIP）",
      "使用你自己的 API Key 接入 OpenAI 兼容模型，支持 DeepSeek、OpenAI、Google Gemini、OpenCode Go、通义千问、Kimi、智谱、硅基流动、讯飞星火、百度千帆、火山引擎（豆包）等常见服务商（预设已按 2026-12 官方文档更新）",
      () => document.getElementById("ai-base-url-input")
    ).settingItem;

    const aiApiConfig = document.createElement("div");
    aiApiConfig.id = "ai-api-config";
    aiApiConfig.className = "bhp-ai-config";

    const aiProviderField = document.createElement("div");
    aiProviderField.className = "bhp-field";
    const aiProviderLabel = document.createElement("label");
    aiProviderLabel.className = "bhp-field-label";
    aiProviderLabel.setAttribute("for", "ai-provider-select");
    aiProviderLabel.textContent = "服务商预设";
    const aiProviderSelect = document.createElement("select");
    aiProviderSelect.id = "ai-provider-select";
    aiProviderSelect.className = "bhp-select";
    Object.entries(AI_PROVIDERS).forEach(([key, provider]) => {
      const option = document.createElement("option");
      option.value = key;
      option.textContent = provider.name;
      aiProviderSelect.appendChild(option);
    });
    aiProviderField.append(aiProviderLabel, aiProviderSelect);

    const aiModelField = document.createElement("div");
    aiModelField.className = "bhp-field";
    const aiModelLabel = document.createElement("label");
    aiModelLabel.className = "bhp-field-label";
    aiModelLabel.setAttribute("for", "ai-model-select");
    aiModelLabel.textContent = "模型名称";
    const aiModelSelect = document.createElement("select");
    aiModelSelect.id = "ai-model-select";
    aiModelSelect.className = "bhp-select";
    aiModelSelect.setAttribute("aria-label", "预设模型列表");
    const aiModelInput = document.createElement("input");
    aiModelInput.id = "ai-model-input";
    aiModelInput.type = "text";
    aiModelInput.className = "bhp-input";
    aiModelInput.placeholder = "也可手动输入模型名称";
    aiModelInput.autocomplete = "off";
    aiModelInput.setAttribute("aria-label", "手动输入模型名称");
    aiModelField.append(aiModelLabel, aiModelSelect, aiModelInput);

    const aiBaseField = document.createElement("div");
    aiBaseField.className = "bhp-field is-full";
    const aiBaseLabel = document.createElement("label");
    aiBaseLabel.className = "bhp-field-label";
    aiBaseLabel.setAttribute("for", "ai-base-url-input");
    aiBaseLabel.textContent = "API 地址（Base URL）";
    const aiBaseUrlInput = document.createElement("input");
    aiBaseUrlInput.id = "ai-base-url-input";
    aiBaseUrlInput.type = "text";
    aiBaseUrlInput.className = "bhp-input";
    aiBaseUrlInput.placeholder = "如 https://api.deepseek.com";
    aiBaseUrlInput.autocomplete = "off";
    aiBaseField.append(aiBaseLabel, aiBaseUrlInput);

    const aiKeyField = document.createElement("div");
    aiKeyField.className = "bhp-field is-full";
    const aiKeyLabel = document.createElement("label");
    aiKeyLabel.className = "bhp-field-label";
    aiKeyLabel.setAttribute("for", "ai-api-key-input");
    aiKeyLabel.textContent = "API Key";
    const aiApiKeyInput = document.createElement("input");
    aiApiKeyInput.id = "ai-api-key-input";
    aiApiKeyInput.type = "password";
    aiApiKeyInput.className = "bhp-input";
    aiApiKeyInput.placeholder = "sk-...";
    aiApiKeyInput.autocomplete = "off";
    aiApiKeyInput.spellcheck = false;
    aiKeyField.append(aiKeyLabel, aiApiKeyInput);

    const aiTempField = document.createElement("div");
    aiTempField.className = "bhp-field";
    const aiTempLabel = document.createElement("label");
    aiTempLabel.className = "bhp-field-label";
    aiTempLabel.setAttribute("for", "ai-temperature-input");
    aiTempLabel.textContent = "温度（可选）";
    const aiTemperatureInput = document.createElement("input");
    aiTemperatureInput.id = "ai-temperature-input";
    aiTemperatureInput.type = "number";
    aiTemperatureInput.min = "0";
    aiTemperatureInput.max = "2";
    aiTemperatureInput.step = "0.1";
    aiTemperatureInput.className = "bhp-input";
    aiTemperatureInput.placeholder = "留空使用默认";
    aiTempField.append(aiTempLabel, aiTemperatureInput);

    const aiMaxTokensField = document.createElement("div");
    aiMaxTokensField.className = "bhp-field";
    const aiMaxTokensLabel = document.createElement("label");
    aiMaxTokensLabel.className = "bhp-field-label";
    aiMaxTokensLabel.setAttribute("for", "ai-max-tokens-input");
    aiMaxTokensLabel.textContent = "最大回复 Token";
    const aiMaxTokensInput = document.createElement("input");
    aiMaxTokensInput.id = "ai-max-tokens-input";
    aiMaxTokensInput.type = "number";
    aiMaxTokensInput.min = "16";
    aiMaxTokensInput.max = "4096";
    aiMaxTokensInput.step = "1";
    aiMaxTokensInput.className = "bhp-input";
    aiMaxTokensInput.placeholder = "512";
    aiMaxTokensField.append(aiMaxTokensLabel, aiMaxTokensInput);

    const aiGrid = document.createElement("div");
    aiGrid.className = "bhp-ai-grid";
    aiGrid.append(
      aiProviderField,
      aiModelField,
      aiBaseField,
      aiKeyField,
      aiTempField,
      aiMaxTokensField
    );

    const aiTestRow = document.createElement("div");
    aiTestRow.className = "bhp-ai-test-row";
    const aiTestBtn = document.createElement("button");
    aiTestBtn.type = "button";
    aiTestBtn.id = "ai-test-btn";
    aiTestBtn.className = "bhp-btn bhp-btn-soft bhp-btn-sm";
    aiTestBtn.textContent = "测试连接";
    const aiTestStatus = document.createElement("span");
    aiTestStatus.id = "ai-test-status";
    aiTestStatus.textContent = "填写完成后可点击测试连接";
    aiTestRow.append(aiTestBtn, aiTestStatus);

    const aiHint = document.createElement("div");
    aiHint.className = "bhp-field-hint";
    aiHint.textContent =
      "接口需兼容 OpenAI Chat Completions（Base URL 以服务商文档为准，火山引擎方舟可填写模型名或推理接入点 ID）。服务商预设与模型会随版本更新，可在「模型名称」下拉中选择全部预设模型，也可在下方手动输入其他模型。API Key 仅保存在本地浏览器，不会上传到 VAH 服务器。";

    aiApiConfig.append(aiGrid, aiTestRow, aiHint);
    aiApiSetting.append(aiApiConfig);

    const currentProvider = AI_PROVIDERS[settings.ai.provider]
      ? settings.ai.provider
      : "deepseek";
    aiProviderSelect.value = currentProvider;
    const currentPreset = AI_PROVIDERS[currentProvider];
    aiBaseUrlInput.value =
      settings.ai.baseUrl || currentPreset.baseUrl || "";
    aiApiKeyInput.value = settings.ai.apiKey || "";
    aiModelInput.value =
      settings.ai.model || currentPreset.defaultModel || "";
    aiTemperatureInput.value =
      settings.ai.temperature === null ||
      settings.ai.temperature === undefined
        ? ""
        : String(settings.ai.temperature);
    aiMaxTokensInput.value = String(settings.ai.maxTokens || 512);
    updateAIModelOptions(currentProvider, aiModelInput.value);

    const aiConfigLocked = !state.activation.isActivated;
    [
      aiProviderSelect,
      aiModelSelect,
      aiModelInput,
      aiBaseUrlInput,
      aiApiKeyInput,
      aiTemperatureInput,
      aiMaxTokensInput,
      aiTestBtn,
    ].forEach((el) => {
      if (aiConfigLocked) {
        el.disabled = true;
        el.title = "激活 VIP 后可配置";
      }
    });
    if (aiConfigLocked) {
      aiApiConfig.classList.add("is-locked");
    }

    aiProviderSelect.addEventListener("change", () => {
      const key = aiProviderSelect.value;
      settings.ai.provider = key;
      const preset = AI_PROVIDERS[key] || AI_PROVIDERS.custom;
      if (preset.baseUrl) {
        aiBaseUrlInput.value = preset.baseUrl;
        settings.ai.baseUrl = preset.baseUrl;
      }
      if (preset.defaultModel) {
        aiModelInput.value = preset.defaultModel;
        settings.ai.model = preset.defaultModel;
      }
      updateAIModelOptions(key, aiModelInput.value);
      aiTestStatus.className = "";
      aiTestStatus.textContent = "配置已切换，可点击测试连接";
    });

    aiBaseUrlInput.addEventListener("input", () => {
      settings.ai.baseUrl = aiBaseUrlInput.value.trim();
    });
    aiApiKeyInput.addEventListener("input", () => {
      settings.ai.apiKey = aiApiKeyInput.value.trim();
    });
    aiModelSelect.addEventListener("change", () => {
      const value = aiModelSelect.value;
      if (!value) return;
      aiModelInput.value = value;
      settings.ai.model = value;
      aiTestStatus.className = "";
      aiTestStatus.textContent = "配置已切换，可点击测试连接";
    });
    aiModelInput.addEventListener("input", () => {
      const value = aiModelInput.value.trim();
      settings.ai.model = value;
      if (!aiModelSelect.disabled) {
        const preset =
          AI_PROVIDERS[aiProviderSelect.value] || AI_PROVIDERS.custom;
        aiModelSelect.value = (preset.models || []).includes(value)
          ? value
          : "";
      }
    });
    aiTemperatureInput.addEventListener("input", () => {
      settings.ai.temperature = aiTemperatureInput.value.trim();
    });
    aiMaxTokensInput.addEventListener("input", () => {
      const value = parseInt(aiMaxTokensInput.value, 10);
      settings.ai.maxTokens =
        Number.isFinite(value) && value >= 16 ? value : 512;
    });

    aiTestBtn.addEventListener("click", async () => {
      if (aiConfigLocked) {
        showActivationDialog();
        return;
      }

      settings.ai.provider = aiProviderSelect.value;
      settings.ai.baseUrl = aiBaseUrlInput.value.trim();
      settings.ai.apiKey = aiApiKeyInput.value.trim();
      settings.ai.model = aiModelInput.value.trim();
      settings.ai.temperature = aiTemperatureInput.value.trim();
      const maxTokensValue = parseInt(aiMaxTokensInput.value, 10);
      settings.ai.maxTokens =
        Number.isFinite(maxTokensValue) && maxTokensValue >= 16
          ? maxTokensValue
          : 512;

      aiTestBtn.disabled = true;
      aiTestBtn.textContent = "测试中...";
      aiTestStatus.className = "";
      aiTestStatus.textContent = "正在连接 AI 接口...";

      try {
        const reply = await AIService.testConnection();
        aiTestStatus.className = "is-success";
        aiTestStatus.textContent = `连接成功：${reply.slice(0, 40)}`;
        showNotification("AI 接口连接成功");
      } catch (error) {
        aiTestStatus.className = "is-error";
        aiTestStatus.textContent = `连接失败：${error.message}`;
        showNotification("AI 接口连接失败", "error");
      } finally {
        aiTestBtn.disabled = aiConfigLocked;
        aiTestBtn.textContent = "测试连接";
      }
    });

    aiSettingsPanel.append(aiApiSetting);

    const roleSetting = createSettingItem(
      "AI 角色定位",
      "定义 AI 在对话中的角色、语气和回复边界",
      () => document.getElementById("ai-role-input")
    ).settingItem;

    const roleInput = document.createElement("textarea");
    roleInput.id = "ai-role-input";
    roleInput.rows = 4;
    roleInput.className = "bhp-textarea";
    roleInput.placeholder = "描述 AI 回复时的身份、语气和注意事项";
    roleInput.value = settings.ai.role || "";
    if (!state.activation.isActivated) {
      roleInput.disabled = true;
      roleInput.classList.add("is-locked");
      roleInput.title = "激活后可编辑";
    }
    roleSetting.append(roleInput);
    aiSettingsPanel.append(roleSetting);

    const greetingsSetting = createSettingItem(
      "自我介绍",
      "首次沟通时依次发送的自我介绍内容",
      () => document.getElementById("greetings-container")
    ).settingItem;

    const greetingsContainer = document.createElement("div");
    greetingsContainer.id = "greetings-container";
    greetingsContainer.className = "bhp-greetings";

    const greetingsList = document.createElement("div");
    greetingsList.id = "greetings-list";
    greetingsList.className = "bhp-greetings-list";

    const addGreetingBtn = document.createElement("button");
    addGreetingBtn.type = "button";
    addGreetingBtn.className = "bhp-btn bhp-btn-soft bhp-btn-sm";
    addGreetingBtn.textContent = "+ 添加自我介绍";
    addGreetingBtn.addEventListener("click", () => addGreetingItem());

    greetingsContainer.append(greetingsList, addGreetingBtn);
    greetingsSetting.append(greetingsContainer);

    // AI 个性化自我介绍
    const aiGreetingBox = document.createElement("div");
    aiGreetingBox.id = "ai-greeting-box";
    aiGreetingBox.className = "bhp-ai-greeting";

    const aiGreetingHead = document.createElement("div");
    aiGreetingHead.className = "bhp-ai-greeting-head";
    const aiGreetingTextWrap = document.createElement("div");
    const aiGreetingTitle = document.createElement("div");
    aiGreetingTitle.className = "bhp-ai-greeting-title";
    aiGreetingTitle.textContent = "AI 个性化自我介绍（VIP）";
    const aiGreetingDesc = document.createElement("div");
    aiGreetingDesc.className = "bhp-ai-greeting-desc";
    aiGreetingDesc.textContent =
      "首次沟通时结合简历与当前岗位自动生成开场白；生成失败或关闭时自动使用上方预设自我介绍";
    aiGreetingTextWrap.append(aiGreetingTitle, aiGreetingDesc);
    const dynamicGreetingToggle = createToggleSwitch(
      "dynamic-greeting",
      settings.dynamicGreeting,
      (checked) => {
        settings.dynamicGreeting = checked;
      },
      true
    );
    aiGreetingHead.append(aiGreetingTextWrap, dynamicGreetingToggle);

    const aiGreetingRow = document.createElement("div");
    aiGreetingRow.className = "bhp-ai-greeting-row";
    const greetJobInput = document.createElement("input");
    greetJobInput.type = "text";
    greetJobInput.id = "greet-job-title-input";
    greetJobInput.className = "bhp-input";
    greetJobInput.placeholder = "目标岗位（可选），如 Java开发工程师";
    greetJobInput.autocomplete = "off";
    const generateGreetingBtn = document.createElement("button");
    generateGreetingBtn.type = "button";
    generateGreetingBtn.id = "generate-greeting-btn";
    generateGreetingBtn.className = "bhp-btn bhp-btn-soft bhp-btn-sm";
    generateGreetingBtn.textContent = "AI 生成开场白";
    aiGreetingRow.append(greetJobInput, generateGreetingBtn);

    const greetPreviewInput = document.createElement("textarea");
    greetPreviewInput.id = "greet-preview-input";
    greetPreviewInput.className = "bhp-textarea";
    greetPreviewInput.rows = 3;
    greetPreviewInput.placeholder = "生成的开场白会显示在这里，可手动修改后保存";

    const aiGreetingFooter = document.createElement("div");
    aiGreetingFooter.className = "bhp-ai-greeting-row";
    const saveGreetingBtn = document.createElement("button");
    saveGreetingBtn.type = "button";
    saveGreetingBtn.id = "save-generated-greeting-btn";
    saveGreetingBtn.className = "bhp-btn bhp-btn-primary bhp-btn-sm";
    saveGreetingBtn.textContent = "保存为自我介绍";
    const greetPreviewStatus = document.createElement("span");
    greetPreviewStatus.id = "greet-preview-status";
    greetPreviewStatus.textContent = "结合默认简历与目标岗位生成个性化开场白";
    aiGreetingFooter.append(saveGreetingBtn, greetPreviewStatus);

    [
      greetJobInput,
      generateGreetingBtn,
      greetPreviewInput,
      saveGreetingBtn,
    ].forEach((el) => {
      if (!state.activation.isActivated) {
        el.disabled = true;
        el.title = "激活 VIP 后可配置";
      }
    });

    generateGreetingBtn.addEventListener("click", async () => {
      if (!state.activation.isActivated) {
        showActivationDialog();
        return;
      }
      const resume = ResumeManager.getActiveResume();
      if (!resume) {
        showNotification("请先在「简历中心」上传一份简历", "error");
        greetPreviewStatus.className = "is-error";
        greetPreviewStatus.textContent = "请先上传简历";
        return;
      }
      const config = AIService.getConfig();
      if (!config.baseUrl || !config.apiKey || !config.model) {
        showNotification("请先完成上方 AI 模型接口配置", "error");
        greetPreviewStatus.className = "is-error";
        greetPreviewStatus.textContent = "请先配置 AI 接口";
        return;
      }
      generateGreetingBtn.disabled = true;
      generateGreetingBtn.textContent = "生成中...";
      greetPreviewStatus.className = "";
      greetPreviewStatus.textContent = "AI 正在结合简历生成开场白...";
      try {
        const text = await AIService.generateGreeting({
          jobTitle:
            greetJobInput.value.trim() || Core.getPositionName() || "目标岗位",
          company: "",
        });
        greetPreviewInput.value = text;
        greetPreviewStatus.className = "is-success";
        greetPreviewStatus.textContent = `已生成（${text.length} 字），可编辑后保存`;
      } catch (error) {
        greetPreviewStatus.className = "is-error";
        greetPreviewStatus.textContent = `生成失败：${error.message}`;
        showNotification("生成失败：" + error.message, "error");
      } finally {
        generateGreetingBtn.disabled = false;
        generateGreetingBtn.textContent = "AI 生成开场白";
      }
    });

    saveGreetingBtn.addEventListener("click", () => {
      if (!state.activation.isActivated) {
        showActivationDialog();
        return;
      }
      const text = greetPreviewInput.value.trim();
      if (!text) {
        showNotification("请先生成或填写开场白内容", "error");
        return;
      }
      if (!Array.isArray(state.settings.greetingsList)) {
        state.settings.greetingsList = [];
      }
      state.settings.greetingsList.push({
        id: Date.now().toString(),
        content: text,
      });
      StatePersistence.saveState();
      renderGreetingsList();
      greetPreviewStatus.className = "is-success";
      greetPreviewStatus.textContent = "已保存到上方自我介绍列表";
      showNotification("已保存为自我介绍");
    });

    aiGreetingBox.append(
      aiGreetingHead,
      aiGreetingRow,
      greetPreviewInput,
      aiGreetingFooter
    );
    greetingsSetting.append(aiGreetingBox);
    aiSettingsPanel.append(greetingsSetting);

    // ---------- 高级设置 ----------
    const advancedSettingsPanel = document.createElement("div");
    advancedSettingsPanel.id = "advanced-settings-panel";
    advancedSettingsPanel.className = "bhp-tab-panel";
    advancedSettingsPanel.style.display = "none";

    const analyticsPanel = document.createElement("div");
    analyticsPanel.id = "analytics-settings-panel";
    analyticsPanel.className = "bhp-tab-panel";
    analyticsPanel.style.display = "none";
    const toolsPanel = createDataToolsPanel();

    const createToggleSetting = ({
      id,
      title,
      description,
      value,
      requiresActivation = false,
      onChange,
    }) => {
      const result = createSettingItem(title, description, () =>
        document.getElementById(`toggle-${id}`)
      );
      const toggle = createToggleSwitch(
        id,
        value,
        onChange,
        requiresActivation
      );
      result.descriptionContainer.append(toggle);
      return result.settingItem;
    };

    const autoReplySetting = createToggleSetting({
      id: "auto-reply-mode",
      title: "AI 回复模式",
      description: "开启后使用你在「聊天设置」中配置的 AI 接口自动回复 HR 消息",
      value: isVipActive() && settings.autoReply,
      requiresActivation: true,
      onChange: (checked) => {
        settings.autoReply = checked;
      },
    });

    const desktopNotifySetting = createToggleSetting({
      id: "desktop-notify",
      title: "桌面通知与提示音",
      description:
        "运行中遇到验证码/安全验证、临时风控冷却、关键 HR 消息、等待切换城市或队列完成时，发送浏览器桌面通知并播放提示音（首次开启需允许通知权限）",
      value: settings.desktopNotify,
      onChange: (checked) => {
        settings.desktopNotify = checked;
        if (checked) {
          NotifyCenter.requestPermission().then((result) => {
            if (result === "denied") {
              showNotification(
                "浏览器已拒绝通知权限，可在地址栏站点设置中重新允许",
                "info"
              );
            }
          });
        }
      },
    });

    const autoTakeoverSetting = createToggleSetting({
      id: "auto-takeover-key-message",
      title: "关键消息自动转人工接管",
      description:
        "HR 提到面试/到岗/联系方式/录用/薪资等关键内容，或 AI 判断有约面试意向时，自动标记人工接管、暂停该会话的自动回复，并发送提醒；关闭后仍会提醒，但继续由 AI 自动回复",
      value: isVipActive() && settings.autoTakeoverOnKeyMessage !== false,
      requiresActivation: true,
      onChange: (checked) => {
        settings.autoTakeoverOnKeyMessage = checked;
      },
    });

    const autoSendResumeSetting = createToggleSetting({
      id: "auto-send-resume",
      title: "自动发送附件简历",
      description: "开启后系统将在首次沟通时自动发送附件简历给 HR（多份简历会按岗位智能匹配）",
      value: settings.useAutoSendResume,
      requiresActivation: true,
      onChange: (checked) => {
        settings.useAutoSendResume = checked;
      },
    });

    const autoResumeMentionSetting = createToggleSetting({
      id: "auto-resume-mention",
      title: "HR 提到简历时自动发送（VIP）",
      description:
        "HR 消息里提到「简历」时，自动同意简历请求卡片，或智能匹配岗位并发送附件简历；已发送过则跳过重复发送",
      value: settings.autoResumeOnMention,
      requiresActivation: true,
      onChange: (checked) => {
        settings.autoResumeOnMention = checked;
      },
    });

    const dedupeCompaniesSetting = createToggleSetting({
      id: "dedupe-companies",
      title: "避免重复投递同一公司（VIP）",
      description:
        "本地缓存已投递过的公司，之后遇到同名公司自动跳过，避免重复投递；可在「投递数据」中重置缓存",
      value: settings.dedupeCompanies,
      requiresActivation: true,
      onChange: (checked) => {
        settings.dedupeCompanies = checked;
      },
    });

    const humanizeSetting = createToggleSetting({
      id: "humanize-mode",
      title: "拟人化反检测",
      description:
        "随机鼠标轨迹、点击位置抖动、分段打字、随机停顿与休息，降低固定脚本特征（建议保持开启并合理控制投递频率）",
      value: settings.humanizeMode,
      requiresActivation: false,
      onChange: (checked) => {
        settings.humanizeMode = checked;
      },
    });

    const excludeHeadhuntersSetting = createToggleSetting({
      id: "exclude-headhunters",
      title: "投递时排除猎头",
      description: "开启后将不会向猎头职位自动投递简历",
      value: settings.excludeHeadhunters,
      requiresActivation: true,
      onChange: (checked) => {
        settings.excludeHeadhunters = checked;
      },
    });

    const dailyLimitSetting = createSettingItem(
      "每日投递上限",
      "每天最多成功投递的岗位数量，0 表示不限制，次日自动重置",
      () => document.getElementById("daily-limit-input")
    ).settingItem;

    const dailyLimitInput = document.createElement("input");
    dailyLimitInput.id = "daily-limit-input";
    dailyLimitInput.type = "number";
    dailyLimitInput.min = "0";
    dailyLimitInput.step = "1";
    dailyLimitInput.className = "bhp-input";
    dailyLimitInput.value = String(settings.dailyApplyLimit ?? 0);
    dailyLimitInput.addEventListener("input", () => {
      const value = parseInt(dailyLimitInput.value, 10);
      settings.dailyApplyLimit =
        Number.isFinite(value) && value > 0 ? value : 0;
      updateDailyApplyDisplay();
    });
    dailyLimitSetting.append(dailyLimitInput);

    const randomDelayResult = createSettingItem(
      "随机投递间隔",
      "每次投递前随机等待一段时间，降低账号风控风险",
      () => document.getElementById("random-delay-min")
    );
    const randomDelaySetting = randomDelayResult.settingItem;

    const randomDelayInputs = document.createElement("div");
    randomDelayInputs.id = "random-delay-inputs";
    randomDelayInputs.className = "bhp-delay-row";

    const updateRandomDelayState = () => {
      const disabled = !settings.randomDelayEnabled;
      randomDelayInputs.style.opacity = disabled ? "0.5" : "1";
      randomDelayInputs.style.pointerEvents = disabled ? "none" : "auto";
    };

    const randomDelayToggle = createToggleSwitch(
      "random-delay",
      settings.randomDelayEnabled,
      (checked) => {
        settings.randomDelayEnabled = checked;
        updateRandomDelayState();
      }
    );
    randomDelayResult.descriptionContainer.append(randomDelayToggle);

    const createDelayInput = (id, value, placeholder) => {
      const input = document.createElement("input");
      input.id = id;
      input.type = "number";
      input.min = "0";
      input.step = "0.5";
      input.className = "bhp-input";
      input.value = String(value ?? 0);
      input.placeholder = placeholder;
      return input;
    };

    const randomMinInput = createDelayInput(
      "random-delay-min",
      settings.randomDelayMin,
      "最小秒数"
    );
    const randomMaxInput = createDelayInput(
      "random-delay-max",
      settings.randomDelayMax,
      "最大秒数"
    );

    randomMinInput.addEventListener("input", () => {
      const value = parseFloat(randomMinInput.value);
      settings.randomDelayMin =
        Number.isFinite(value) && value >= 0 ? value : 0;
    });

    randomMaxInput.addEventListener("input", () => {
      const value = parseFloat(randomMaxInput.value);
      settings.randomDelayMax =
        Number.isFinite(value) && value >= 0 ? value : 0;
    });

    const randomSep = document.createElement("span");
    randomSep.className = "bhp-delay-sep";
    randomSep.textContent = "~";

    const randomUnit = document.createElement("span");
    randomUnit.className = "bhp-delay-unit";
    randomUnit.textContent = "秒";

    randomDelayInputs.append(
      randomMinInput,
      randomSep,
      randomMaxInput,
      randomUnit
    );
    randomDelaySetting.append(randomDelayInputs);
    updateRandomDelayState();

    // 图片简历
    if (!state.settings.imageResumes) {
      state.settings.imageResumes = [];
    }

    const hasImageResumes = state.settings.imageResumes.length > 0;
    if (!hasImageResumes) {
      settings.useAutoSendImageResume = false;
    }

    const imageResumeResult = createSettingItem(
      "发送图片简历",
      "首次沟通发送图片简历（需先上传 JPG 格式图片）",
      () => document.getElementById("toggle-auto-send-image-resume")
    );
    const imageResumeSetting = imageResumeResult.settingItem;

    const autoSendImageResumeToggle = createToggleSwitch(
      "auto-send-image-resume",
      hasImageResumes && settings.useAutoSendImageResume,
      (checked) => {
        if (
          checked &&
          (!state.settings.imageResumes ||
            state.settings.imageResumes.length === 0)
        ) {
          showNotification("请先上传 JPG 格式的图片简历", "error");
          return false;
        }
        settings.useAutoSendImageResume = checked;
        return true;
      },
      true
    );
    imageResumeResult.descriptionContainer.append(autoSendImageResumeToggle);

    const fileInputContainer = document.createElement("div");
    fileInputContainer.className = "bhp-file-box";

    const addResumeBtn = document.createElement("button");
    addResumeBtn.type = "button";
    addResumeBtn.id = "add-image-resume-btn";
    addResumeBtn.className = "bhp-btn bhp-btn-soft bhp-btn-sm";
    addResumeBtn.textContent = "+ 添加图片简历";

    const fileNameDisplay = document.createElement("div");
    fileNameDisplay.id = "image-resume-filename";
    fileNameDisplay.className = "bhp-file-info";

    const hiddenFileInput = document.createElement("input");
    hiddenFileInput.id = "image-resume-input";
    hiddenFileInput.type = "file";
    hiddenFileInput.accept = ".jpg,.jpeg";
    hiddenFileInput.style.display = "none";

    const uploadedResumesContainer = document.createElement("div");
    uploadedResumesContainer.id = "uploaded-resumes-container";
    uploadedResumesContainer.className = "bhp-file-list";

    const updateResumeCount = () => {
      const count = state.settings.imageResumes
        ? state.settings.imageResumes.length
        : 0;
      fileNameDisplay.textContent =
        count > 0
          ? `已上传 ${count} / 5 个图片简历`
          : "未上传图片简历（仅支持 JPG）";
    };

    function renderResumeItem(resume, index) {
      const resumeItem = document.createElement("div");
      resumeItem.className = "bhp-resume-item";

      const fileNameSpan = document.createElement("span");
      fileNameSpan.className = "bhp-resume-name";
      fileNameSpan.textContent = resume.path;
      fileNameSpan.title = resume.path;

      const deleteBtn = document.createElement("button");
      deleteBtn.type = "button";
      deleteBtn.className = "bhp-btn-icon-danger";
      deleteBtn.textContent = "删除";

      deleteBtn.addEventListener("click", () => {
        state.settings.imageResumes.splice(index, 1);
        renderUploadedResumes();

        if (state.settings.imageResumes.length === 0) {
          state.settings.useAutoSendImageResume = false;
          const toggleInput = document.getElementById(
            "toggle-auto-send-image-resume"
          );
          if (toggleInput && toggleInput.checked) {
            toggleInput.checked = false;
            toggleInput.dispatchEvent(new Event("change"));
          }
        }

        if (
          typeof StatePersistence !== "undefined" &&
          StatePersistence.saveState
        ) {
          StatePersistence.saveState();
        }
      });

      resumeItem.append(fileNameSpan, deleteBtn);
      return resumeItem;
    }

    function renderUploadedResumes() {
      uploadedResumesContainer.innerHTML = "";
      (state.settings.imageResumes || []).forEach((resume, index) => {
        uploadedResumesContainer.appendChild(renderResumeItem(resume, index));
      });
      updateResumeCount();
    }

    renderUploadedResumes();

    addResumeBtn.addEventListener("click", () => {
      if (state.settings.imageResumes.length >= 5) {
        showNotification("最多添加 5 个图片简历", "info");
      } else {
        hiddenFileInput.click();
      }
    });

    hiddenFileInput.addEventListener("change", (e) => {
      if (!e.target.files || !e.target.files[0]) return;
      const file = e.target.files[0];
      const fileName = file.name.toLowerCase();

      if (!fileName.endsWith(".jpg") && !fileName.endsWith(".jpeg")) {
        showNotification("仅支持 JPG / JPEG 格式的图片文件", "error");
        hiddenFileInput.value = "";
        return;
      }

      const isDuplicate = state.settings.imageResumes.some(
        (resume) => resume.path === file.name
      );
      if (isDuplicate) {
        showNotification("该文件名已存在", "error");
        hiddenFileInput.value = "";
        return;
      }

      const reader = new FileReader();
      reader.onload = function (event) {
        state.settings.imageResumes.push({
          path: file.name,
          data: event.target.result,
        });
        renderUploadedResumes();

        if (!state.settings.useAutoSendImageResume) {
          settings.useAutoSendImageResume = true;
          const toggleInput = document.getElementById(
            "toggle-auto-send-image-resume"
          );
          if (toggleInput && !toggleInput.checked) {
            toggleInput.checked = true;
            toggleInput.dispatchEvent(new Event("change"));
          }
        }

        if (
          typeof StatePersistence !== "undefined" &&
          StatePersistence.saveState
        ) {
          StatePersistence.saveState();
        }
      };
      reader.readAsDataURL(file);
      e.target.value = "";
    });

    fileInputContainer.append(
      addResumeBtn,
      fileNameDisplay,
      uploadedResumesContainer,
      hiddenFileInput
    );
    imageResumeSetting.append(fileInputContainer);

    // 招聘者状态多选
    const recruiterStatusSetting = createSettingItem(
      "投递招聘者状态（多选）",
      "仅投递所选活跃等级及更活跃的招聘者（如选择 3 日内活跃，则在线 / 今日活跃也会投递）",
      () => document.querySelector("#recruiter-status-select .select-header")
    ).settingItem;

    const statusSelect = document.createElement("div");
    statusSelect.id = "recruiter-status-select";
    statusSelect.className = "custom-select";

    const statusHeader = document.createElement("div");
    statusHeader.className = "select-header";

    const statusDisplay = document.createElement("div");
    statusDisplay.className = "select-value";
    statusDisplay.textContent = getStatusDisplayText();

    const statusClear = document.createElement("button");
    statusClear.type = "button";
    statusClear.className = "select-clear";
    statusClear.innerHTML = "×";
    statusClear.title = "清空选择";

    const statusIcon = document.createElement("div");
    statusIcon.className = "select-icon";
    statusIcon.innerHTML = "&#9660;";

    statusHeader.append(statusDisplay, statusClear, statusIcon);

    const statusOptions = document.createElement("div");
    statusOptions.className = "select-options";

    const statusOptionsList = [
      { value: "不限", text: "不限" },
      { value: "在线", text: "在线" },
      { value: "刚刚活跃", text: "刚刚活跃" },
      { value: "今日活跃", text: "今日活跃" },
      { value: "3日内活跃", text: "3日内活跃" },
      { value: "本周活跃", text: "本周活跃" },
      { value: "本月活跃", text: "本月活跃" },
      { value: "半年前活跃", text: "半年前活跃" },
    ];

    statusOptionsList.forEach((option) => {
      const isSelected =
        Array.isArray(settings.recruiterActivityStatus) &&
        settings.recruiterActivityStatus.includes(option.value);

      const statusOption = document.createElement("div");
      statusOption.className =
        "select-option" + (isSelected ? " selected" : "");
      statusOption.dataset.value = option.value;

      const checkIcon = document.createElement("span");
      checkIcon.className = "check-icon";
      checkIcon.innerHTML = "✓";
      checkIcon.style.display = isSelected ? "inline" : "none";

      const textSpan = document.createElement("span");
      textSpan.textContent = option.text;

      statusOption.append(checkIcon, textSpan);
      statusOption.addEventListener("click", (e) => {
        e.stopPropagation();
        toggleStatusOption(option.value);
      });

      statusOptions.appendChild(statusOption);
    });

    statusHeader.addEventListener("click", () => {
      if (!isVipActive()) {
        showActivationDialog();
        return;
      }
      const willOpen = !statusSelect.classList.contains("open");
      statusSelect.classList.toggle("open", willOpen);
      const settingEl = statusSelect.closest(".setting-item");
      if (settingEl) {
        settingEl.classList.toggle("is-dropdown-open", willOpen);
      }
      statusSelect.classList.remove("open-up");
      if (willOpen) {
        const headerRect = statusHeader.getBoundingClientRect();
        const scrollPanel = statusSelect.closest(".bhp-tab-panel");
        const panelRect = scrollPanel
          ? scrollPanel.getBoundingClientRect()
          : { bottom: window.innerHeight };
        const optionsHeight = Math.min(
          244,
          statusOptions.scrollHeight + 20
        );
        if (panelRect.bottom - headerRect.bottom < optionsHeight + 16) {
          statusSelect.classList.add("open-up");
        }
      }
    });

    statusClear.addEventListener("click", (e) => {
      e.stopPropagation();
      settings.recruiterActivityStatus = [];
      updateStatusOptions();
    });

    document.addEventListener("click", (e) => {
      if (!statusSelect.contains(e.target)) {
        statusSelect.classList.remove("open");
        statusSelect.classList.remove("open-up");
        const settingEl = statusSelect.closest(".setting-item");
        if (settingEl) settingEl.classList.remove("is-dropdown-open");
      }
    });

    statusSelect.append(statusHeader, statusOptions);
    recruiterStatusSetting.append(statusSelect);

    const activeHoursResult = createSettingItem(
      "运行时段（24 小时制）",
      "仅在设定时段内自动投递与智能聊天，格式 9-23；留空表示不限时段",
      () => document.getElementById("active-hours-input")
    );
    const activeHoursSetting = activeHoursResult.settingItem;
    const activeHoursInput = document.createElement("input");
    activeHoursInput.id = "active-hours-input";
    activeHoursInput.type = "text";
    activeHoursInput.className = "bhp-input";
    activeHoursInput.value = settings.activeHours || "";
    activeHoursInput.placeholder = "9-23（留空不限）";
    activeHoursInput.addEventListener("input", () => {
      settings.activeHours = activeHoursInput.value.trim();
    });
    activeHoursSetting.append(activeHoursInput);

    const dailyStartResult = createSettingItem(
      "每日开始投递时间",
      "设置每天的投递开始时间（24 小时制，例如 09:30）；到点前自动等待，留空表示不限开始时间（运行时段仍会生效）",
      () => document.getElementById("daily-start-time-input")
    );
    const dailyStartSetting = dailyStartResult.settingItem;
    const dailyStartRow = document.createElement("div");
    dailyStartRow.style.display = "flex";
    dailyStartRow.style.gap = "8px";
    dailyStartRow.style.alignItems = "center";
    dailyStartRow.style.marginTop = "8px";
    const dailyStartInput = document.createElement("input");
    dailyStartInput.id = "daily-start-time-input";
    dailyStartInput.type = "time";
    dailyStartInput.className = "bhp-input";
    const initialDailyStart = parseDailyStartTime(settings.dailyStartTime);
    dailyStartInput.value =
      initialDailyStart == null ? "" : formatDailyStartTime(initialDailyStart);
    dailyStartInput.style.flex = "1";
    dailyStartInput.addEventListener("input", () => {
      const parsed = parseDailyStartTime(dailyStartInput.value);
      settings.dailyStartTime = parsed == null ? "" : formatDailyStartTime(parsed);
    });
    dailyStartInput.addEventListener("change", () => {
      const parsed = parseDailyStartTime(dailyStartInput.value);
      settings.dailyStartTime = parsed == null ? "" : formatDailyStartTime(parsed);
    });
    const clearDailyStartBtn = createTextButton("不限制", "ghost", () => {
      dailyStartInput.value = "";
      settings.dailyStartTime = "";
    });
    clearDailyStartBtn.style.whiteSpace = "nowrap";
    clearDailyStartBtn.style.padding = "8px 12px";
    clearDailyStartBtn.style.fontSize = "12px";
    dailyStartRow.append(dailyStartInput, clearDailyStartBtn);
    dailyStartSetting.append(dailyStartRow);

    const deliveryWeekdaysResult = createSettingItem(
      "投递工作日",
      "仅选中的星期自动投递；全部选中或全部不选表示每天；可快速选择工作日 / 周末，也可单独勾选",
      () => document.getElementById("delivery-weekday-1")
    );
    const deliveryWeekdaysSetting = deliveryWeekdaysResult.settingItem;
    const weekdaysWrap = document.createElement("div");
    weekdaysWrap.id = "delivery-weekdays-wrap";
    weekdaysWrap.style.display = "flex";
    weekdaysWrap.style.flexWrap = "wrap";
    weekdaysWrap.style.gap = "6px";
    weekdaysWrap.style.marginTop = "8px";
    const weekdayNames = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
    const refreshWeekdayButtons = () => {
      const selected = normalizeDeliveryWeekdays(settings.deliveryWeekdays);
      const everyDay = selected.length === 0;
      weekdayButtons.forEach((btn, index) => {
        const active = everyDay || selected.includes(index + 1);
        btn.style.opacity = active ? "1" : "0.42";
        btn.style.outline = active ? "2px solid currentColor" : "none";
        btn.style.outlineOffset = "1px";
        btn.setAttribute("aria-pressed", active ? "true" : "false");
      });
      weekdayPresetButtons.forEach(({ btn, preset }) => {
        const days = normalizeDeliveryWeekdays(preset.days);
        const active =
          days.length === 0
            ? everyDay
            : !everyDay &&
              days.length === selected.length &&
              days.every((day) => selected.includes(day));
        btn.style.opacity = active ? "1" : "0.58";
        btn.style.outline = active ? "2px solid currentColor" : "none";
        btn.style.outlineOffset = "1px";
      });
    };
    const weekdayButtons = weekdayNames.map((name, index) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.id = `delivery-weekday-${index + 1}`;
      btn.className = "bhp-chip";
      btn.textContent = name;
      btn.style.cursor = "pointer";
      btn.style.fontFamily = "inherit";
      btn.addEventListener("click", () => {
        const current = normalizeDeliveryWeekdays(settings.deliveryWeekdays);
        const allDays = [1, 2, 3, 4, 5, 6, 7];
        const base = current.length ? current : allDays;
        const day = index + 1;
        const next = base.includes(day)
          ? base.filter((item) => item !== day)
          : [...base, day];
        settings.deliveryWeekdays = normalizeDeliveryWeekdays(next);
        refreshWeekdayButtons();
      });
      weekdaysWrap.appendChild(btn);
      return btn;
    });
    const weekdayPresets = [
      { label: "每天", days: [] },
      { label: "工作日", days: [1, 2, 3, 4, 5] },
      { label: "周末", days: [6, 7] },
    ];
    const weekdayPresetButtons = weekdayPresets.map((preset) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "bhp-chip";
      btn.textContent = preset.label;
      btn.style.cursor = "pointer";
      btn.style.fontFamily = "inherit";
      btn.style.marginLeft = "2px";
      btn.addEventListener("click", () => {
        settings.deliveryWeekdays = normalizeDeliveryWeekdays(preset.days);
        refreshWeekdayButtons();
      });
      weekdaysWrap.appendChild(btn);
      return { btn, preset };
    });
    refreshWeekdayButtons();
    weekdaysWrap.__refresh = refreshWeekdayButtons;
    deliveryWeekdaysSetting.append(weekdaysWrap);

    const autoShutdownSetting = createToggleSetting({
      id: "auto-shutdown-enabled",
      title: "投递完成后自动关机",
      description:
        "任务队列全部完成或达到每日上限后，通过本机关机助手自动关闭电脑；需先运行关机助手并填写下方令牌",
      value: isVipActive() && !!settings.autoShutdownEnabled,
      requiresActivation: true,
      onChange: (checked) => {
        settings.autoShutdownEnabled = checked;
      },
    });

    const autoShutdownDelayResult = createSettingItem(
      "关机倒计时（秒）",
      "投递完成后延迟多久关机，默认 60 秒；设为 0 立即关机，最多 3600 秒",
      () => document.getElementById("auto-shutdown-delay")
    );
    const autoShutdownDelaySetting = autoShutdownDelayResult.settingItem;
    const autoShutdownDelayInput = document.createElement("input");
    autoShutdownDelayInput.id = "auto-shutdown-delay";
    autoShutdownDelayInput.type = "number";
    autoShutdownDelayInput.min = "0";
    autoShutdownDelayInput.max = "3600";
    autoShutdownDelayInput.step = "1";
    autoShutdownDelayInput.className = "bhp-input";
    autoShutdownDelayInput.value = String(settings.autoShutdownDelaySec ?? 60);
    autoShutdownDelayInput.addEventListener("input", () => {
      const value = parseInt(autoShutdownDelayInput.value, 10);
      settings.autoShutdownDelaySec =
        Number.isFinite(value) && value >= 0 ? Math.min(3600, value) : 60;
    });
    autoShutdownDelaySetting.append(autoShutdownDelayInput);

    const shutdownTokenResult = createSettingItem(
      "关机助手令牌",
      "在电脑上运行 shutdown-helper.ps1 后复制生成的令牌填入此处；点击右侧按钮可测试连接，令牌仅保存在本地浏览器",
      () => document.getElementById("shutdown-helper-token")
    );
    const shutdownTokenSetting = shutdownTokenResult.settingItem;
    const shutdownTokenRow = document.createElement("div");
    shutdownTokenRow.style.display = "flex";
    shutdownTokenRow.style.gap = "8px";
    shutdownTokenRow.style.alignItems = "center";
    shutdownTokenRow.style.marginTop = "8px";
    const shutdownTokenInput = document.createElement("input");
    shutdownTokenInput.id = "shutdown-helper-token";
    shutdownTokenInput.type = "text";
    shutdownTokenInput.className = "bhp-input";
    shutdownTokenInput.autocomplete = "off";
    shutdownTokenInput.spellcheck = false;
    shutdownTokenInput.placeholder = "运行关机助手后复制令牌";
    shutdownTokenInput.value = settings.shutdownHelperToken || "";
    shutdownTokenInput.style.flex = "1";
    shutdownTokenInput.addEventListener("input", () => {
      settings.shutdownHelperToken = shutdownTokenInput.value.trim();
    });
    const shutdownTestBtn = createTextButton("测试关机助手", "ghost", async () => {
      settings.shutdownHelperToken = shutdownTokenInput.value.trim();
      if (!settings.shutdownHelperToken) {
        showNotification("请先填写关机助手令牌", "error");
        shutdownTokenInput.focus();
        return;
      }
      shutdownTestBtn.disabled = true;
      const originalText = shutdownTestBtn.textContent;
      shutdownTestBtn.textContent = "测试中...";
      try {
        saveSettings();
        await testShutdownHelperConnection(settings.shutdownHelperToken);
        showNotification("关机助手连接成功");
      } catch (error) {
        showNotification(
          `关机助手连接失败：${(error && error.message) || "请确认已运行关机助手且令牌一致"}`,
          "error"
        );
      } finally {
        shutdownTestBtn.disabled = false;
        shutdownTestBtn.textContent = originalText;
      }
    });
    shutdownTestBtn.style.whiteSpace = "nowrap";
    shutdownTestBtn.style.padding = "8px 12px";
    shutdownTestBtn.style.fontSize = "12px";
    shutdownTokenRow.append(shutdownTokenInput, shutdownTestBtn);
    shutdownTokenSetting.append(shutdownTokenRow);

    const followUpEnabledSetting = createToggleSetting({
      id: "follow-up-enabled",
      title: "多日未读自动跟进",
      description:
        "投递后超过设定天数仍无回复（未读 / 已读不回）时，在聊天页或「我的沟通」中打开该会话后自动发送一次跟进消息；可在下方设置间隔天数与话术",
      value: isVipActive() && settings.autoFollowUpEnabled !== false,
      requiresActivation: true,
      onChange: (checked) => {
        settings.autoFollowUpEnabled = checked;
      },
    });

    const followUpDaysResult = createSettingItem(
      "跟进间隔（天）",
      "投递满多少天仍无回复时自动跟进一次，默认 3 天（1-30 天）",
      () => document.getElementById("follow-up-days")
    );
    const followUpDaysSetting = followUpDaysResult.settingItem;
    const followUpDaysInput = document.createElement("input");
    followUpDaysInput.id = "follow-up-days";
    followUpDaysInput.type = "number";
    followUpDaysInput.min = "1";
    followUpDaysInput.max = "30";
    followUpDaysInput.step = "1";
    followUpDaysInput.className = "bhp-input";
    followUpDaysInput.value = String(settings.followUpDays ?? 3);
    followUpDaysInput.addEventListener("input", () => {
      const value = parseInt(followUpDaysInput.value, 10);
      settings.followUpDays = Number.isFinite(value) && value >= 1 ? Math.min(30, value) : 3;
    });
    followUpDaysSetting.append(followUpDaysInput);

    const followUpMaxResult = createSettingItem(
      "每日跟进上限",
      "每天最多自动跟进多少个会话，0 表示不限，默认 20",
      () => document.getElementById("follow-up-max-per-day")
    );
    const followUpMaxSetting = followUpMaxResult.settingItem;
    const followUpMaxInput = document.createElement("input");
    followUpMaxInput.id = "follow-up-max-per-day";
    followUpMaxInput.type = "number";
    followUpMaxInput.min = "0";
    followUpMaxInput.max = "200";
    followUpMaxInput.step = "1";
    followUpMaxInput.className = "bhp-input";
    followUpMaxInput.value = String(settings.followUpMaxPerDay ?? 20);
    followUpMaxInput.addEventListener("input", () => {
      const value = parseInt(followUpMaxInput.value, 10);
      settings.followUpMaxPerDay = Number.isFinite(value) && value >= 0 ? Math.min(200, value) : 20;
    });
    followUpMaxSetting.append(followUpMaxInput);

    const followUpMessageResult = createSettingItem(
      "跟进话术",
      "多日未回复时自动发送的跟进内容，留空使用默认话术",
      () => document.getElementById("follow-up-message")
    );
    const followUpMessageSetting = followUpMessageResult.settingItem;
    const followUpMessageInput = document.createElement("textarea");
    followUpMessageInput.id = "follow-up-message";
    followUpMessageInput.className = "bhp-input";
    followUpMessageInput.rows = 3;
    followUpMessageInput.placeholder = FollowUpManager.defaultMessage;
    followUpMessageInput.value = settings.followUpMessage || "";
    followUpMessageInput.addEventListener("input", () => {
      settings.followUpMessage = followUpMessageInput.value.trim();
    });
    followUpMessageSetting.append(followUpMessageInput);

    advancedSettingsPanel.append(
      autoReplySetting,
      desktopNotifySetting,
      autoTakeoverSetting,
      autoSendResumeSetting,
      autoResumeMentionSetting,
      dedupeCompaniesSetting,
      humanizeSetting,
      excludeHeadhuntersSetting,
      dailyLimitSetting,
      randomDelaySetting,
      imageResumeSetting,
      recruiterStatusSetting,
      activeHoursSetting,
      dailyStartSetting,
      deliveryWeekdaysSetting,
      autoShutdownSetting,
      autoShutdownDelaySetting,
      shutdownTokenSetting,
      followUpEnabledSetting,
      followUpDaysSetting,
      followUpMaxSetting,
      followUpMessageSetting
    );

    if (!isVipActive()) {
      [
        [autoReplySetting, "AI 回复模式"],
        [autoTakeoverSetting, "关键消息自动转人工接管"],
        [autoSendResumeSetting, "自动发送附件简历"],
        [autoResumeMentionSetting, "HR 提到简历时自动发送"],
        [dedupeCompaniesSetting, "避免重复投递同一公司"],
        [excludeHeadhuntersSetting, "投递时排除猎头"],
        [imageResumeSetting, "发送图片简历"],
        [recruiterStatusSetting, "投递招聘者状态筛选"],
        [activeHoursSetting, "运行时段"],
        [dailyStartSetting, "每日开始投递时间"],
        [deliveryWeekdaysSetting, "投递工作日"],
        [autoShutdownSetting, "投递完成后自动关机"],
        [autoShutdownDelaySetting, "关机倒计时"],
        [shutdownTokenSetting, "关机助手令牌"],
        [followUpEnabledSetting, "多日未读自动跟进"],
        [followUpDaysSetting, "跟进间隔"],
        [followUpMaxSetting, "每日跟进上限"],
        [followUpMessageSetting, "跟进话术"],
      ].forEach(([el, name]) => markVipLockedSetting(el, name));
      if (!analyticsTab.querySelector(".bhp-vip-tag")) {
        const analyticsVipTag = document.createElement("span");
        analyticsVipTag.className = "bhp-vip-tag";
        analyticsVipTag.textContent = "VIP";
        analyticsTab.appendChild(analyticsVipTag);
      }
    }

    aiTab.addEventListener("click", () => {
      setActiveTab(aiTab, aiSettingsPanel);
    });

    advancedTab.addEventListener("click", () => {
      setActiveTab(advancedTab, advancedSettingsPanel);
    });

    analyticsTab.addEventListener("click", () => {
      setActiveTab(analyticsTab, analyticsPanel);
      renderAnalyticsPanel();
    });

    toolsTab.addEventListener("click", () => {
      setActiveTab(toolsTab, toolsPanel);
      refreshDataToolsPanel();
    });

    const dialogFooter = document.createElement("div");
    dialogFooter.className = "bhp-modal-footer";

    const cancelBtn = createTextButton("取消", "ghost", () => {
      closeDialog(dialog);
    });

    const saveBtn = createTextButton("保存设置", "primary", () => {
      try {
        const aiRoleInput = document.getElementById("ai-role-input");
        settings.ai.role = aiRoleInput ? aiRoleInput.value : "";
        saveSettings();
        showNotification("设置已保存");
        closeDialog(dialog);
      } catch (error) {
        showNotification("保存失败: " + error.message, "error");
        console.error("保存设置失败:", error);
      }
    });

    dialogFooter.append(cancelBtn, saveBtn);

    dialogContent.append(
      tabsContainer,
      aiSettingsPanel,
      advancedSettingsPanel,
      analyticsPanel,
      toolsPanel
    );
    dialog.append(dialogHeader, dialogContent, dialogFooter);

    return dialog;
  }

  function showSettingsDialog() {
    ActivationManager.refreshActivation();
    let dialog = document.getElementById("boss-settings-dialog");
    const vipState = isVipActive() ? "1" : "0";
    if (dialog && dialog.dataset.vipState !== vipState) {
      dialog.remove();
      dialog = null;
    }
    if (!dialog) {
      dialog = createSettingsDialog();
      dialog.dataset.vipState = vipState;
      document.body.appendChild(dialog);
    }
    const statusSelectEl = dialog.querySelector("#recruiter-status-select");
    if (statusSelectEl) {
      statusSelectEl.classList.remove("open", "open-up");
      const settingEl = statusSelectEl.closest(".setting-item");
      if (settingEl) settingEl.classList.remove("is-dropdown-open");
    }

    openDialog(dialog);
    loadSettingsIntoUI();
  }

  function toggleStatusOption(value) {
    if (!Array.isArray(settings.recruiterActivityStatus)) {
      settings.recruiterActivityStatus = ["不限"];
    }

    if (value === "不限") {
      settings.recruiterActivityStatus =
        settings.recruiterActivityStatus.includes("不限") ? [] : ["不限"];
    } else if (settings.recruiterActivityStatus.includes("不限")) {
      settings.recruiterActivityStatus = [value];
    } else {
      if (settings.recruiterActivityStatus.includes(value)) {
        settings.recruiterActivityStatus =
          settings.recruiterActivityStatus.filter((v) => v !== value);
      } else {
        settings.recruiterActivityStatus.push(value);
      }

      if (settings.recruiterActivityStatus.length === 0) {
        settings.recruiterActivityStatus = ["不限"];
      }
    }

    if (state.settings) {
      state.settings.recruiterActivityStatus = settings.recruiterActivityStatus;
    }

    updateStatusOptions();
  }

  function updateStatusOptions() {
    const options = document.querySelectorAll(
      "#recruiter-status-select .select-option"
    );
    options.forEach((option) => {
      const isSelected = settings.recruiterActivityStatus.includes(
        option.dataset.value
      );
      option.className = "select-option" + (isSelected ? " selected" : "");
      option.querySelector(".check-icon").style.display = isSelected
        ? "inline"
        : "none";

      if (option.dataset.value === "不限") {
        if (isSelected) {
          options.forEach((opt) => {
            if (opt.dataset.value !== "不限") {
              opt.className = "select-option";
              opt.querySelector(".check-icon").style.display = "none";
            }
          });
        }
      } else if (settings.recruiterActivityStatus.includes("不限")) {
        option.querySelector(".check-icon").style.display = "none";
        option.className = "select-option";
      }
    });

    const displayEl = document.querySelector(
      "#recruiter-status-select .select-value"
    );
    if (displayEl) {
      displayEl.textContent = getStatusDisplayText();
    }

    const clearEl = document.querySelector(
      "#recruiter-status-select .select-clear"
    );
    if (clearEl) {
      clearEl.style.display =
        settings.recruiterActivityStatus.length > 0 &&
        !settings.recruiterActivityStatus.includes("不限")
          ? "inline"
          : "none";
    }

    if (state.settings) {
      state.settings.recruiterActivityStatus = settings.recruiterActivityStatus;
    }
  }

  function getStatusDisplayText() {
    if (settings.recruiterActivityStatus.includes("不限")) {
      return "不限";
    }

    if (settings.recruiterActivityStatus.length === 0) {
      return "请选择";
    }

    if (settings.recruiterActivityStatus.length <= 2) {
      return settings.recruiterActivityStatus.join("、");
    }

    return `${settings.recruiterActivityStatus[0]}、${settings.recruiterActivityStatus[1]}等${settings.recruiterActivityStatus.length}项`;
  }

  function showActivationDialog() {
    let dialog = document.getElementById("boss-activation-dialog");
    if (!dialog) {
      dialog = createActivationDialog();
      document.body.appendChild(dialog);
    }
    const accountHint = dialog.querySelector("#activation-account-hint");
    if (accountHint) {
      const binding =
        typeof AccountIdentity !== "undefined" ? AccountIdentity.get() : null;
      if (binding) {
        accountHint.textContent = `当前登录账号：${AccountIdentity.getDisplayText()}（激活码将绑定该账号）`;
      } else {
        accountHint.textContent =
          "未识别到当前登录账号，请先登录账号后再激活";
      }
    }
    openDialog(dialog);
  }

  function createActivationDialog() {
    const dialog = document.createElement("div");
    dialog.id = "boss-activation-dialog";
    dialog.className = "bhp-modal";

    const header = createDialogHeader(
      "开通 VIP 会员",
      "boss-activation-dialog",
      "解锁 AI 简历、智能沟通与投递数据分析"
    );

    const body = document.createElement("div");
    body.className = "bhp-activation-body";
    body.style.maxHeight = "calc(100vh - 150px)";
    body.style.overflowY = "auto";

    const badge = document.createElement("div");
    badge.className = "bhp-vip-badge";
    badge.textContent = "VIP 会员";

    const title = document.createElement("h3");
    title.className = "bhp-vip-title";
    title.textContent = "选择你的方案";

    const planGrid = document.createElement("div");
    planGrid.className = "bhp-plan-grid";

    const createPlanCard = (planId, plan, featured = false) => {
      const card = document.createElement("div");
      card.className = "bhp-plan-card" + (featured ? " is-featured" : "");

      const tag = document.createElement("div");
      tag.className = "bhp-plan-tag";
      tag.textContent = plan.tag || (featured ? "推荐" : "灵活体验");

      const name = document.createElement("div");
      name.className = "bhp-plan-name";
      name.textContent = plan.name;

      const price = document.createElement("div");
      price.className = "bhp-plan-price";
      price.textContent = plan.priceText;
      const unit = document.createElement("span");
      unit.textContent = plan.unit;
      price.appendChild(unit);

      const note = document.createElement("div");
      note.className = "bhp-plan-note";
      note.textContent = plan.note;

      const link = document.createElement("a");
      link.className =
        "bhp-plan-btn " +
        (featured ? "bhp-plan-btn-primary" : "bhp-plan-btn-soft");
      link.id = `vip-purchase-${planId}`;
      link.href = plan.purchaseUrl;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = plan.buttonText || `购买${plan.name}`;

      card.append(tag, name, price, note, link);
      return card;
    };

    planGrid.append(
      createPlanCard("monthly", VIP.plans.monthly, false),
      createPlanCard("permanent", VIP.plans.permanent, false),
      createPlanCard("universalMonthly", VIP.plans.universalMonthly, false),
      createPlanCard("universalPermanent", VIP.plans.universalPermanent, true)
    );

    const divider = document.createElement("div");
    divider.className = "bhp-activation-divider";
    divider.textContent = "已有激活码？";

    const accountHint = document.createElement("div");
    accountHint.id = "activation-account-hint";
    accountHint.className = "bhp-field-hint";
    accountHint.style.margin = "8px 0 0";
    accountHint.textContent = "正在识别当前登录账号...";

    const field = document.createElement("div");
    field.className = "bhp-activation-field";

    const label = document.createElement("label");
    label.className = "bhp-field-label";
    label.setAttribute("for", "activation-code-input");
    label.style.marginBottom = "6px";
    label.textContent = "激活码";

    const codeInput = document.createElement("input");
    codeInput.type = "text";
    codeInput.id = "activation-code-input";
    codeInput.className = "bhp-input";
    codeInput.placeholder = "请输入您的激活码";
    codeInput.autocomplete = "off";
    codeInput.spellcheck = false;

    const status = document.createElement("div");
    status.id = "activation-status";

    field.append(label, codeInput, status);

    const activateBtn = document.createElement("button");
    activateBtn.type = "button";
    activateBtn.id = "activate-btn";
    activateBtn.className = "bhp-btn bhp-btn-primary";
    activateBtn.textContent = "立即激活";

    const hintRow = document.createElement("div");
    hintRow.className = "bhp-vip-link-row";
    hintRow.textContent =
      "购买后自动发放 36 位激活码；单端卡仅限对应脚本使用，通用卡（￥39.9/月、￥59.9/永久）可在 BOSS、智联、猎聘、前程无忧、鱼泡五个脚本各激活一次（分别绑定当前登录账号，切换账号后需重新激活）";

    body.append(
      badge,
      title,
      planGrid,
      divider,
      accountHint,
      field,
      activateBtn,
      hintRow
    );

    const setStatus = (message, type = "") => {
      status.textContent = message || "";
      status.classList.remove("is-error", "is-success");
      if (type === "error") status.classList.add("is-error");
      if (type === "success") status.classList.add("is-success");
    };

    const doActivate = async () => {
      const code = codeInput.value.trim();
      if (!code) {
        setStatus("请输入激活码", "error");
        codeInput.focus();
        return;
      }

      if (!ActivationManager.validateCardKey(code)) {
        setStatus("激活码格式不正确，请检查后重新粘贴", "error");
        codeInput.focus();
        return;
      }

      activateBtn.disabled = true;
      activateBtn.textContent = "激活中...";
      setStatus("正在验证激活码...");

      try {
        const result = await ActivationManager.activateWithCardKey(code);
        if (result) {
          const planName = result.plan === "monthly" ? "月卡" : "永久卡";
          setStatus(`激活成功（${planName}），正在刷新页面...`, "success");
          showNotification(`激活成功，已开通 ${planName}`);
          setTimeout(() => {
            closeDialog(dialog);
            location.reload();
          }, 900);
        }
      } catch (error) {
        const message = error.message.includes("The user aborted a request.")
          ? "激活请求出错，请刷新页面后重试"
          : error.message;
        setStatus(message || "激活失败，请稍后重试", "error");
        showNotification("激活失败", "error");
      } finally {
        activateBtn.disabled = false;
        activateBtn.textContent = "立即激活";
      }
    };

    activateBtn.addEventListener("click", doActivate);
    codeInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") doActivate();
    });
    codeInput.addEventListener("input", () => {
      if (status.textContent) setStatus("");
    });

    dialog.append(header, body);
    return dialog;
  }

  function showFriendLinksDialog() {
    let dialog = document.getElementById("boss-friend-links-dialog");
    if (!dialog) {
      dialog = createFriendLinksDialog();
      document.body.appendChild(dialog);
    }
    openDialog(dialog);
  }

  function createFriendLinksDialog() {
    const dialog = document.createElement("div");
    dialog.id = "boss-friend-links-dialog";
    dialog.className = "bhp-modal";

    const header = createDialogHeader(
      "友情链接",
      "boss-friend-links-dialog",
      "VAH 作品与相关页面 · 点击按钮在新标签页打开"
    );

    const body = document.createElement("div");
    body.className = "bhp-friend-links-body";

    const sections = Array.isArray(FRIEND_LINKS) ? FRIEND_LINKS : [];
    sections.forEach((section) => {
      const sectionEl = document.createElement("div");
      sectionEl.className = "bhp-friend-links-section";

      const title = document.createElement("div");
      title.className = "bhp-friend-links-section-title";
      title.textContent = section.title || "";
      sectionEl.appendChild(title);

      (section.items || []).forEach((item) => {
        const card = document.createElement("div");
        card.className = "bhp-friend-link-card";

        const info = document.createElement("div");
        info.className = "bhp-friend-link-info";
        const name = document.createElement("div");
        name.className = "bhp-friend-link-name";
        name.textContent = item.name || "";
        info.appendChild(name);
        if (item.desc) {
          const desc = document.createElement("div");
          desc.className = "bhp-friend-link-desc";
          desc.textContent = item.desc;
          info.appendChild(desc);
        }

        const actions = document.createElement("div");
        actions.className = "bhp-friend-link-actions";
        (item.links || []).forEach((link) => {
          const anchor = document.createElement("a");
          anchor.className = "bhp-friend-link-btn";
          anchor.href = link.url;
          anchor.target = "_blank";
          anchor.rel = "noopener noreferrer";
          anchor.textContent = link.label;
          anchor.title = link.url;
          actions.appendChild(anchor);
        });

        card.append(info, actions);
        sectionEl.appendChild(card);
      });

      body.appendChild(sectionEl);
    });

    dialog.append(header, body);
    return dialog;
  }

  // AI 服务：OpenAI 兼容 Chat Completions 接口，支持用户自定义 API 地址、Key 和模型
  const AIService = {
    getConfig() {
      const ai = (settings && settings.ai) || {};
      const providerKey =
        ai.provider && AI_PROVIDERS[ai.provider] ? ai.provider : "custom";
      const preset = AI_PROVIDERS[providerKey] || AI_PROVIDERS.custom;

      const baseUrl =
        String(ai.baseUrl || "").trim() || preset.baseUrl || "";
      const model =
        String(ai.model || "").trim() || preset.defaultModel || "";
      const apiKey = String(ai.apiKey || "").trim();
      const role = String(
        ai.role || localStorage.getItem("aiRole") || DEFAULT_AI_ROLE
      ).trim();

      let temperature = null;
      if (
        ai.temperature !== "" &&
        ai.temperature !== null &&
        ai.temperature !== undefined
      ) {
        const parsedTemperature = Number(ai.temperature);
        if (Number.isFinite(parsedTemperature)) {
          temperature = Math.min(2, Math.max(0, parsedTemperature));
        }
      }

      let maxTokens = Number(ai.maxTokens);
      if (!Number.isFinite(maxTokens) || maxTokens < 16) maxTokens = 512;
      maxTokens = Math.min(4096, Math.floor(maxTokens));

      return {
        provider: providerKey,
        baseUrl,
        model,
        apiKey,
        role,
        temperature,
        maxTokens,
      };
    },

    getEndpoint(baseUrl) {
      let url = String(baseUrl || "")
        .trim()
        .replace(/\/+$/, "");
      if (!url) return "";
      if (/\/chat\/completions$/i.test(url)) return url;
      return `${url}/chat/completions`;
    },

    getOpencodeSessionId() {
      const storageKey = "opencodeSessionId";
      try {
        const existing = localStorage.getItem(storageKey);
        if (existing) return existing;
        let randomPart = "";
        try {
          if (typeof crypto !== "undefined" && crypto.getRandomValues) {
            const bytes = new Uint8Array(12);
            crypto.getRandomValues(bytes);
            randomPart = Array.from(bytes, (b) =>
              b.toString(16).padStart(2, "0")
            ).join("");
          }
        } catch (e) {
          randomPart = "";
        }
        if (!randomPart) {
          randomPart = `${Date.now().toString(36)}${Math.random()
            .toString(36)
            .slice(2, 12)}`;
        }
        const sessionId = `ses_${randomPart}`;
        localStorage.setItem(storageKey, sessionId);
        return sessionId;
      } catch (e) {
        return `ses_${Date.now().toString(36)}`;
      }
    },

    extractMessageText(el) {
      return zlExtractText(el);
    },

    getConversationHistory(options = {}) {
      const limit = Number(options.limit) || MAX_CHAT_HISTORY_MESSAGES;
      const maxChars = Number(options.maxChars) || MAX_CHAT_HISTORY_CHARS;
      try {
        const nodes = zlGetChatMessageNodes();
        const history = [];

        nodes.forEach((el) => {
          if (el.querySelector(".message-card-wrap")) return;
          const friend = zlIsFriendMessage(el);
          const self = zlIsSelfMessage(el);
          if (!friend && !self) return;
          const role = friend ? "user" : "assistant";
          const text = this.extractMessageText(el);
          if (!text) return;
          history.push({ role, content: text });
        });

        // 仅保留最近 20 条对话，同时限制总字数，避免超出模型上下文
        const sliced = history.slice(-limit);
        while (
          sliced.length > 2 &&
          sliced.reduce((sum, item) => sum + item.content.length, 0) >
            maxChars
        ) {
          sliced.shift();
        }
        return sliced;
      } catch (e) {
        return [];
      }
    },

    getResumeContext() {
      try {
        if (typeof ResumeManager === "undefined") return "";
        return ResumeManager.getContextForActive();
      } catch (e) {
        return "";
      }
    },

    buildMessages(userMessage, history = [], extra = {}) {
      const cfg = this.getConfig();
      const messages = [];
      const systemParts = [];
      if (cfg.role) systemParts.push(cfg.role);

      let resumeContext = extra.resumeContext;
      if (resumeContext === undefined) {
        resumeContext = this.getResumeContext();
      }
      if (resumeContext) {
        systemParts.push(
          `【求职者简历摘要】\n${String(resumeContext).slice(0, 1800)}`
        );
      }

      const jobTitle = String(extra.jobTitle || "").trim();
      const company = String(extra.company || "").trim();
      if (jobTitle || company) {
        systemParts.push(
          `【当前沟通岗位】${jobTitle || "未知岗位"}${
            company ? "｜" + company : ""
          }`
        );
      }

      if (extra.structured !== false) {
        systemParts.push(STRUCTURED_REPLY_PROMPT);
      }

      if (systemParts.length) {
        messages.push({ role: "system", content: systemParts.join("\n\n") });
      }

      const cleanedUser = String(userMessage || "").trim();
      const hist = Array.isArray(history) ? history.slice() : [];

      // 去掉历史末尾与当前消息重复的那条 HR 消息
      while (
        hist.length &&
        hist[hist.length - 1].role === "user" &&
        String(hist[hist.length - 1].content || "").trim() === cleanedUser
      ) {
        hist.pop();
      }

      // 合并连续相同角色，兼容要求消息交替的接口
      const merged = [];
      for (const item of hist) {
        if (!item || !item.content) continue;
        const last = merged[merged.length - 1];
        if (last && last.role === item.role) {
          last.content += "\n" + item.content;
        } else {
          merged.push({ role: item.role, content: item.content });
        }
      }

      messages.push(...merged);
      if (cleanedUser) {
        messages.push({ role: "user", content: cleanedUser });
      }
      return messages;
    },

    cleanReply(text) {
      let reply = String(text || "").trim();
      reply = reply
        .replace(/^```[a-zA-Z]*\s*/, "")
        .replace(/\s*```$/, "")
        .replace(/\r/g, "")
        .replace(/\n+/g, " ")
        .replace(/\s{2,}/g, " ")
        .trim();

      if (
        (reply.startsWith('"') && reply.endsWith('"')) ||
        (reply.startsWith("“") && reply.endsWith("”")) ||
        (reply.startsWith("'") && reply.endsWith("'"))
      ) {
        reply = reply.slice(1, -1).trim();
      }
      return reply;
    },

    parseJsonLoose(text) {
      let raw = String(text || "").trim();
      if (!raw) return null;
      raw = raw
        .replace(/^```(?:json)?\s*/i, "")
        .replace(/\s*```$/i, "")
        .trim();

      const tryParse = (candidate) => {
        try {
          const obj = JSON.parse(candidate);
          return obj && typeof obj === "object" && !Array.isArray(obj)
            ? obj
            : null;
        } catch (e) {
          return null;
        }
      };

      let parsed = tryParse(raw);
      if (parsed) return parsed;

      const start = raw.indexOf("{");
      const end = raw.lastIndexOf("}");
      if (start >= 0 && end > start) {
        let candidate = raw.slice(start, end + 1);
        parsed = tryParse(candidate);
        if (parsed) return parsed;

        candidate = candidate
          .replace(/[“”]/g, '"')
          .replace(/[‘’]/g, "'")
          .replace(/,\s*([}\]])/g, "$1");
        parsed = tryParse(candidate);
        if (parsed) return parsed;

        // 兼容 JSON 字符串内部出现未转义换行的情况
        candidate = candidate.replace(/\n/g, "\\n");
        parsed = tryParse(candidate);
        if (parsed) return parsed;
      }
      return null;
    },

    toBoolean(value) {
      if (typeof value === "boolean") return value;
      if (typeof value === "number") return value !== 0;
      const text = String(value ?? "")
        .trim()
        .toLowerCase();
      return [
        "true",
        "1",
        "yes",
        "y",
        "是",
        "需要",
        "要",
        "有",
        "同意",
        "可以",
        "约",
      ].includes(text);
    },

    normalizeJudgment(obj) {
      const source = obj && typeof obj === "object" ? obj : {};
      const statusRaw = String(
        source.status ?? source.action ?? source.intent ?? ""
      )
        .trim()
        .toLowerCase();

      let status = "continue";
      if (
        /hr[_\s-]?reject|rejected|reject|refus|已拒绝|被拒|拒绝|不合适|招满/.test(
          statusRaw
        )
      ) {
        status = "hr_rejected";
      } else if (
        /decline|polite|refuse_offer|婉拒|我方拒绝|放弃|主动拒绝/.test(statusRaw)
      ) {
        status = "decline";
      } else if (/continue|reply|chat|继续|沟通/.test(statusRaw)) {
        status = "continue";
      }

      let reply = this.cleanReply(
        source.reply ??
          source.回复 ??
          source.content ??
          source.text ??
          source.message ??
          ""
      );
      if (status !== "continue") {
        reply = "";
      }

      const inviteInterview = this.toBoolean(
        source.inviteInterview ??
          source.interview ??
          source.needInterview ??
          source["约面试"] ??
          false
      );
      const sendResume = this.toBoolean(
        source.sendResume ??
          source.needResume ??
          source.resume ??
          source["发简历"] ??
          false
      );
      const reason = String(
        source.reason ?? source.analysis ?? source["依据"] ?? ""
      )
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 120);

      return {
        status,
        reply,
        inviteInterview,
        sendResume,
        reason,
        structured: true,
      };
    },

    parseJudgment(text) {
      const obj = this.parseJsonLoose(text);
      if (obj && ("status" in obj || "reply" in obj || "回复" in obj)) {
        return this.normalizeJudgment(obj);
      }

      const reply = this.cleanReply(text);
      if (!reply) {
        throw new Error("AI 返回内容为空");
      }
      return {
        status: "continue",
        reply,
        inviteInterview: false,
        sendResume: false,
        reason: "AI 未返回结构化 JSON，已按普通回复处理",
        structured: false,
      };
    },

    async judgeReply({ message, history, jobTitle, company }) {
      const messages = this.buildMessages(
        message,
        history || this.getConversationHistory(),
        { jobTitle, company, structured: true }
      );
      const raw = await this.chat(messages);
      return this.parseJudgment(raw);
    },

    async generateGreeting({ jobTitle, company, resumeContext } = {}) {
      const cfg = this.getConfig();
      if (!cfg.baseUrl || !cfg.apiKey || !cfg.model) {
        throw new Error("AI 接口未配置完整，请先在「聊天设置」填写 API 地址、API Key 和模型");
      }
      const context =
        resumeContext !== undefined ? resumeContext : this.getResumeContext();
      if (!context) {
        throw new Error("请先上传简历并完成解析");
      }
      const system = [
        cfg.role,
        `【求职者简历摘要】\n${String(context).slice(0, 1800)}`,
        `【任务】请结合以上简历内容和应聘岗位，写一条用于 智联招聘首次沟通的个性化自我介绍（开场白）。
要求：
1. 只输出开场白正文，不要引号、不要标题、不要 Markdown；
2. 语气真诚自然、积极礼貌，突出与岗位最匹配的 1-2 个技能或经历亮点；
3. 长度控制在 25-70 个汉字，不要编造简历中不存在的关键事实；
4. 不要包含“作为 AI”等字样。`,
      ]
        .filter(Boolean)
        .join("\n\n");
      const user = `应聘岗位：${jobTitle || "目标岗位"}${
        company ? `\n公司：${company}` : ""
      }\n请生成个性化自我介绍。`;
      const raw = await this.chat(
        [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
        { maxTokens: 256 }
      );
      const text = this.cleanReply(raw)
        .replace(/^["“'‘]+|["”'’]+$/g, "")
        .replace(/^(自我介绍|开场白)[:：]\s*/, "")
        .trim();
      if (!text) throw new Error("AI 未生成自我介绍内容");
      return text;
    },

    async analyzeResume(resumeText) {
      const text = String(resumeText || "").trim();
      if (!text) throw new Error("简历内容为空，无法分析");
      const system = `你是一名资深招聘顾问和简历分析师。请分析用户提供的简历文本，提取核心技能、工作经验、教育背景和求职意向。
只输出一个合法的 JSON 对象，不要输出 Markdown 代码块或额外解释，格式如下：
{"name":"姓名，无法判断则为空字符串","years":工作年限数字,"education":["教育背景条目，每条包含学校/学历/专业/时间等关键信息"],"experience":["工作经验条目，每条包含公司/岗位/时间/核心职责或成果"],"skills":["核心技能关键词"],"summary":"80字以内的候选人亮点总结","targetPositions":["求职意向岗位"],"highlights":["2-4条与求职最相关的优势亮点"]}
要求：信息必须来自简历原文，不要编造；数组最多各 8 条，每条尽量精炼（60 字以内）；skills 使用常见规范名称（如 Java、Python、Vue、数据分析等）。`;
      const raw = await this.chat(
        [
          { role: "system", content: system },
          {
            role: "user",
            content: `请分析以下简历：\n\n${text.slice(0, 12000)}`,
          },
        ],
        { maxTokens: 900 }
      );
      const parsed = this.parseJsonLoose(raw);
      if (!parsed) throw new Error("AI 简历分析结果格式异常");
      return parsed;
    },

    parseResponseText(text) {
      let data;
      try {
        data = JSON.parse(text);
      } catch (e) {
        throw new Error(
          "AI 接口返回的不是有效 JSON：" + String(text || "").slice(0, 120)
        );
      }

      if (data && data.error) {
        const err = data.error;
        throw new Error(
          typeof err === "string"
            ? err
            : err.message || err.msg || JSON.stringify(err)
        );
      }

      const choice = Array.isArray(data.choices) ? data.choices[0] : null;
      const code = data.code;
      if (
        choice == null &&
        code !== undefined &&
        code !== 0 &&
        code !== 200
      ) {
        throw new Error(
          data.message || data.msg || `API 错误（Code: ${code}）`
        );
      }

      let content =
        choice?.message?.content ??
        choice?.text ??
        data.output_text ??
        data.output?.text ??
        data.result ??
        data.content ??
        "";

      if (Array.isArray(content)) {
        content = content
          .map((part) => {
            if (typeof part === "string") return part;
            if (part && typeof part === "object") {
              return part.text || part.content || part.message?.content || "";
            }
            return "";
          })
          .join("");
      } else if (content && typeof content === "object") {
        content = content.text || content.content || "";
      }

      content = String(content || "").trim();
      if (!content) {
        const alt = data.data?.choices?.[0]?.message?.content;
        if (alt) content = String(alt).trim();
      }
      if (!content) {
        throw new Error("AI 返回内容为空");
      }
      return content;
    },

    chat(messages, options = {}) {
      const cfg = this.getConfig();
      const endpoint = this.getEndpoint(cfg.baseUrl);
      if (!endpoint) {
        return Promise.reject(
          new Error("未配置 API 地址，请到设置中心填写 Base URL")
        );
      }
      if (!cfg.apiKey) {
        return Promise.reject(
          new Error("未配置 API Key，请到设置中心填写")
        );
      }
      if (!cfg.model) {
        return Promise.reject(
          new Error("未配置模型名称，请到设置中心填写")
        );
      }

      const requestBody = {
        model: cfg.model,
        messages: Array.isArray(messages) ? messages : [],
        stream: false,
      };
      const providerKey = cfg.provider;
      const requestedMaxTokens = Number(options.maxTokens) || cfg.maxTokens;
      // 新版模型普遍默认开启深度思考，思考 Token 也计入输出上限；
      // 对始终思考或未关闭思考的预设预留足够额度，避免短回复/结构化 JSON 被思考耗尽。
      const wideBudgetProviders = ["spark", "qianfan", "siliconflow", "opencode"];
      const alwaysThinking =
        providerKey === "kimi" ||
        providerKey === "gemini" ||
        providerKey === "zhipu" ||
        wideBudgetProviders.includes(providerKey) ||
        (providerKey === "openai" &&
          !/^(?:gpt-4|gpt-3\.5|gpt-6-luna|gpt-5\.(?:4|2|1))/i.test(
            cfg.model
          ));
      const minThinkingTokens = wideBudgetProviders.includes(providerKey)
        ? 2048
        : 1024;
      const maxTokens = Math.max(
        1,
        alwaysThinking
          ? Math.max(requestedMaxTokens, minThinkingTokens)
          : requestedMaxTokens
      );
      const completionTokenField =
        providerKey === "openai" || providerKey === "kimi"
          ? "max_completion_tokens"
          : "max_tokens";
      requestBody[completionTokenField] = maxTokens;

      if (providerKey === "deepseek") {
        requestBody.thinking = { type: "disabled" };
      } else if (providerKey === "qwen") {
        if (/^qwen(?:3|4|-plus|-flash|-turbo)/i.test(cfg.model)) {
          requestBody.enable_thinking = false;
        }
      } else if (providerKey === "zhipu") {
        if (/^glm-(?:[5-9])/i.test(cfg.model)) {
          // GLM-5.x 强制思考，不能传 disabled，改用最低思考强度
          requestBody.thinking = { type: "enabled" };
          requestBody.reasoning_effort = "low";
        }
      } else if (providerKey === "volcengine") {
        if (/^(?:doubao-seed|deepseek-v4|glm-5)/i.test(cfg.model)) {
          requestBody.thinking = { type: "disabled" };
        }
      } else if (providerKey === "openai") {
        if (/^(?:gpt-6-luna|gpt-5\.(?:4|2|1))/i.test(cfg.model)) {
          requestBody.reasoning_effort = "none";
        }
      } else if (providerKey === "kimi") {
        if (/^kimi-k3/i.test(cfg.model)) {
          requestBody.reasoning_effort = "low";
        }
      } else if (providerKey === "gemini") {
        if (/^gemini-(?:4|3\.)/i.test(cfg.model)) {
          requestBody.reasoning_effort = "low";
        }
      }

      const skipTemperature =
        providerKey === "openai" ||
        providerKey === "kimi" ||
        providerKey === "gemini";
      if (cfg.temperature !== null && !skipTemperature) {
        requestBody.temperature = cfg.temperature;
      }

      const payload = JSON.stringify(requestBody);
      const headers = {
        "Content-Type": "application/json",
        Authorization: `Bearer ${cfg.apiKey}`,
      };
      if (providerKey === "opencode") {
        headers["x-opencode-session"] = this.getOpencodeSessionId();
      }
      const timeout = Number(options.timeout) || 60000;

      const handleResponseText = (status, responseText, statusText) => {
        const text = String(responseText || "");
        if (status < 200 || status >= 300) {
          let message = `HTTP ${status}${statusText ? " " + statusText : ""}`;
          try {
            const data = JSON.parse(text);
            const err = data.error || data;
            message =
              (typeof err === "string" ? err : err.message || err.msg) ||
              message;
          } catch (e) {
            // 保留 HTTP 状态信息
          }
          throw new Error(describeAIErrorMessage(message, status));
        }
        return this.parseResponseText(text);
      };

      return new Promise((resolve, reject) => {
        if (typeof GM_xmlhttpRequest === "function") {
          try {
            GM_xmlhttpRequest({
              method: "POST",
              url: endpoint,
              headers,
              data: payload,
              timeout,
              onload: (response) => {
                try {
                  resolve(
                    handleResponseText(
                      response.status,
                      response.responseText,
                      response.statusText
                    )
                  );
                } catch (error) {
                  reject(error);
                }
              },
              onerror: (error) => {
                reject(
                  new Error(
                    "网络请求失败：" +
                      (error?.error ||
                        error?.message ||
                        "请检查 API 地址、网络或跨域设置")
                  )
                );
              },
              ontimeout: () => {
                reject(
                  new Error(`请求超时（${Math.round(timeout / 1000)} 秒）`)
                );
              },
            });
          } catch (error) {
            reject(new Error("发起 AI 请求失败：" + error.message));
          }
          return;
        }

        fetch(endpoint, {
          method: "POST",
          headers,
          body: payload,
        })
          .then(async (response) => {
            const text = await response.text();
            return handleResponseText(
              response.status,
              text,
              response.statusText
            );
          })
          .then(resolve)
          .catch(reject);
      });
    },

    async testConnection() {
      const reply = await this.chat(
        [{ role: "user", content: "请只回复：OK" }],
        { maxTokens: 1024, timeout: 30000 }
      );
      return this.cleanReply(reply) || "OK";
    },
  };

  // ==================== 简历解析 / 分析 / 管理 ====================
  const ResumeParser = {
    normalizeWhitespace(text) {
      return String(text || "")
        .replace(/\r\n?/g, "\n")
        .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, " ")
        .replace(/[ \t\u00A0]+/g, " ")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
    },

    decodeTextBuffer(buffer) {
      const bytes = new Uint8Array(buffer);
      if (bytes.length >= 2) {
        if (bytes[0] === 0xff && bytes[1] === 0xfe) {
          return new TextDecoder("utf-16le").decode(bytes.subarray(2));
        }
        if (bytes[0] === 0xfe && bytes[1] === 0xff) {
          return new TextDecoder("utf-16be").decode(bytes.subarray(2));
        }
      }
      try {
        return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      } catch (e) {
        try {
          return new TextDecoder("gb18030").decode(bytes);
        } catch (e2) {
          return new TextDecoder("utf-8").decode(bytes);
        }
      }
    },

    latin1FromBytes(bytes) {
      let out = "";
      const chunk = 0x8000;
      for (let i = 0; i < bytes.length; i += chunk) {
        out += String.fromCharCode.apply(
          null,
          bytes.subarray(i, Math.min(bytes.length, i + chunk))
        );
      }
      return out;
    },

    async inflateBytes(data, format = "deflate-raw") {
      if (typeof DecompressionStream === "undefined") {
        throw new Error("当前浏览器不支持解压该文件");
      }
      const stream = new Blob([data])
        .stream()
        .pipeThrough(new DecompressionStream(format));
      return new Uint8Array(await new Response(stream).arrayBuffer());
    },

    async extractZipEntry(bytes, targetName) {
      const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      let eocd = -1;
      for (
        let i = bytes.length - 22;
        i >= Math.max(0, bytes.length - 65557);
        i--
      ) {
        if (dv.getUint32(i, true) === 0x06054b50) {
          eocd = i;
          break;
        }
      }
      if (eocd < 0) throw new Error("Word 文档结构损坏");
      const entryCount = dv.getUint16(eocd + 10, true);
      const cdOffset = dv.getUint32(eocd + 16, true);
      let offset = cdOffset;
      for (
        let i = 0;
        i < entryCount && offset + 46 <= bytes.length;
        i++
      ) {
        if (dv.getUint32(offset, true) !== 0x02014b50) break;
        const method = dv.getUint16(offset + 10, true);
        const compSize = dv.getUint32(offset + 20, true);
        const nameLen = dv.getUint16(offset + 28, true);
        const extraLen = dv.getUint16(offset + 30, true);
        const commentLen = dv.getUint16(offset + 32, true);
        const localOffset = dv.getUint32(offset + 42, true);
        const name = new TextDecoder("utf-8").decode(
          bytes.subarray(offset + 46, offset + 46 + nameLen)
        );
        if (name === targetName) {
          const localNameLen = dv.getUint16(localOffset + 26, true);
          const localExtraLen = dv.getUint16(localOffset + 28, true);
          const dataStart = localOffset + 30 + localNameLen + localExtraLen;
          const compressed = bytes.subarray(
            dataStart,
            dataStart + compSize
          );
          if (method === 0) return compressed;
          if (method === 8) {
            return await this.inflateBytes(compressed, "deflate-raw");
          }
          throw new Error("Word 文档使用了不支持的压缩方式");
        }
        offset += 46 + nameLen + extraLen + commentLen;
      }
      throw new Error("Word 文档中未找到正文内容");
    },

    async extractFromDocx(buffer) {
      const xmlBytes = await this.extractZipEntry(
        new Uint8Array(buffer),
        "word/document.xml"
      );
      const xml = new TextDecoder("utf-8").decode(xmlBytes);
      const doc = new DOMParser().parseFromString(xml, "application/xml");
      if (doc.getElementsByTagName("parsererror").length) {
        throw new Error("Word 文档解析失败");
      }
      const paragraphs = Array.from(doc.getElementsByTagName("w:p"));
      const lines = [];
      paragraphs.forEach((p) => {
        let line = "";
        const nodes = p.getElementsByTagName("*");
        for (let i = 0; i < nodes.length; i++) {
          const node = nodes[i];
          if (node.nodeName === "w:t") {
            line += node.textContent || "";
          } else if (node.nodeName === "w:tab") {
            line += "\t";
          } else if (node.nodeName === "w:br" || node.nodeName === "w:cr") {
            line += "\n";
          }
        }
        line = line.replace(/[ \t]+/g, " ").trim();
        if (line) lines.push(line);
      });
      return this.normalizeWhitespace(lines.join("\n"));
    },

    extractLooseBinaryText(bytes) {
      const decoders = ["utf-16le", "gb18030", "utf-8"];
      let best = "";
      let bestScore = 0;
      decoders.forEach((encoding) => {
        let decoded = "";
        try {
          decoded = new TextDecoder(encoding).decode(bytes);
        } catch (e) {
          return;
        }
        const runs =
          decoded.match(
            /[\u4e00-\u9fa5A-Za-z0-9][\u4e00-\u9fa5A-Za-z0-9\u3000-\u303F\uFF00-\uFFEF\s,，。.;；:：@_\-()+/#]{5,}/g
          ) || [];
        const lines = [];
        runs.forEach((run) => {
          const cleaned = run
            .replace(/[\u0000-\u001F]+/g, " ")
            .replace(/\s+/g, " ")
            .trim();
          if (cleaned.length < 5 || cleaned.length > 160) return;
          const cjk = (cleaned.match(/[\u4e00-\u9fa5]/g) || []).length;
          const asciiWords = (cleaned.match(/[A-Za-z]{2,}/g) || []).length;
          if (cjk + asciiWords === 0) return;
          if (!lines.includes(cleaned)) lines.push(cleaned);
        });
        const joined = lines.join("\n");
        const cjkCount = (joined.match(/[\u4e00-\u9fa5]/g) || []).length;
        const score = cjkCount * 2 + joined.length * 0.1;
        if (joined.length >= 20 && score > bestScore) {
          best = joined;
          bestScore = score;
        }
      });
      return this.normalizeWhitespace(best);
    },

    decodeHexPdfString(hex) {
      let normalized = String(hex || "").replace(/[^0-9A-Fa-f]/g, "");
      if (!normalized) return "";
      if (normalized.length % 2 === 1) normalized += "0";
      const bytes = new Uint8Array(normalized.length / 2);
      for (let i = 0; i < bytes.length; i++) {
        bytes[i] = parseInt(normalized.substr(i * 2, 2), 16);
      }
      if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
        let out = "";
        for (let i = 2; i + 1 < bytes.length; i += 2) {
          out += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
        }
        return out;
      }
      try {
        const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        if (text) return text;
      } catch (e) {
        // 非 UTF-8 文本，回退为单字节解码
      }
      return new TextDecoder("latin1").decode(bytes);
    },

    extractPdfTextOperators(content) {
      const decodePdfString = (input) => {
        let out = "";
        for (let i = 0; i < input.length; i++) {
          const ch = input[i];
          if (ch === "\\") {
            const next = input[++i];
            if (next === "n") out += "\n";
            else if (next === "r") out += "\r";
            else if (next === "t") out += "\t";
            else if (next === "b") out += "\b";
            else if (next === "f") out += "\f";
            else if (next === "(" || next === ")" || next === "\\") out += next;
            else if (next !== undefined && /[0-7]/.test(next)) {
              let oct = next;
              for (let k = 0; k < 2 && /[0-7]/.test(input[i + 1]); k++) {
                oct += input[++i];
              }
              out += String.fromCharCode(parseInt(oct, 8));
            } else if (next !== undefined) out += next;
          } else if (ch === "\r" || ch === "\n") {
            // PDF 字符串中的裸换行忽略
          } else {
            out += ch;
          }
        }
        if (out.charCodeAt(0) === 0xfe && out.charCodeAt(1) === 0xff) {
          let res = "";
          for (let i = 2; i + 1 < out.length; i += 2) {
            res += String.fromCharCode((out.charCodeAt(i) << 8) | out.charCodeAt(i + 1));
          }
          return res;
        }
        return out;
      };

      const blocks = content.match(/BT[\s\S]*?ET/g) || [];
      const lines = [];
      blocks.forEach((block) => {
        let line = "";
        const tokenRegex =
          /(\((?:\\.|[^\\()])*\)|<[0-9A-Fa-f\s]+>)\s*(Tj|'|")|\[((?:[^\[\]]|\((?:\\.|[^\\()])*\))*)\]\s*TJ|(T\*|Td|TD|ET)/g;
        let match;
        while ((match = tokenRegex.exec(block))) {
          if (match[3] !== undefined) {
            const parts =
              match[3].match(/\((?:\\.|[^\\()])*\)|<[0-9A-Fa-f\s]+>/g) || [];
            parts.forEach((part) => {
              if (part.startsWith("(")) {
                line += decodePdfString(part.slice(1, -1));
              } else {
                line += this.decodeHexPdfString(part.slice(1, -1));
              }
            });
          } else if (match[1] !== undefined) {
            if (match[1].startsWith("(")) {
              line += decodePdfString(match[1].slice(1, -1));
            } else {
              line += this.decodeHexPdfString(match[1].slice(1, -1));
            }
          } else if (match[4]) {
            line += "\n";
          }
        }
        if (line.trim()) lines.push(line);
      });
      return lines.join("\n").replace(/[ \t]+/g, " ");
    },

    async extractPdfFallback(bytes) {
      const raw = this.latin1FromBytes(bytes);
      const chunks = raw.match(/stream\r?\n[\s\S]*?\r?\n?endstream/g) || [];
      const texts = [];
      for (const chunk of chunks) {
        let content = chunk
          .replace(/^stream\r?\n?/, "")
          .replace(/\r?\n?endstream$/, "");
        let streamBytes = new Uint8Array(content.length);
        for (let i = 0; i < content.length; i++) {
          streamBytes[i] = content.charCodeAt(i) & 0xff;
        }
        let decoded = "";
        const looksZlib =
          streamBytes.length > 2 &&
          streamBytes[0] === 0x78 &&
          (streamBytes[1] === 0x01 ||
            streamBytes[1] === 0x5e ||
            streamBytes[1] === 0x9c ||
            streamBytes[1] === 0xda);
        if (looksZlib) {
          try {
            const inflated = await this.inflateBytes(streamBytes, "deflate");
            decoded = this.latin1FromBytes(inflated);
          } catch (e) {
            continue;
          }
        } else {
          decoded = content;
        }
        if (!/BT[\s\S]*ET|Tj|TJ/.test(decoded)) continue;
        texts.push(this.extractPdfTextOperators(decoded));
      }
      return this.normalizeWhitespace(texts.join("\n"));
    },

    async extractFromPdf(buffer) {
      const bytes = new Uint8Array(buffer);
      const pdfjs =
        typeof pdfjsLib !== "undefined"
          ? pdfjsLib
          : typeof window !== "undefined" && window.pdfjsLib
          ? window.pdfjsLib
          : null;
      if (pdfjs && typeof pdfjs.getDocument === "function") {
        try {
          if (
            pdfjs.GlobalWorkerOptions &&
            !pdfjs.GlobalWorkerOptions.workerSrc
          ) {
            pdfjs.GlobalWorkerOptions.workerSrc =
              "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
          }
          const task = pdfjs.getDocument({
            data: bytes.slice(),
            useWorkerFetch: false,
            isEvalSupported: false,
            disableFontFace: true,
          });
          const pdf = await task.promise;
          const pageCount = Math.min(pdf.numPages || 0, 40);
          const pages = [];
          for (let p = 1; p <= pageCount; p++) {
            const page = await pdf.getPage(p);
            const content = await page.getTextContent();
            let pageText = "";
            let lastY = null;
            (content.items || []).forEach((item) => {
              const str = String(item.str || "");
              if (!str) return;
              const y = Array.isArray(item.transform)
                ? Math.round(item.transform[5])
                : null;
              if (lastY !== null && y !== null && Math.abs(y - lastY) > 2) {
                pageText += "\n";
              }
              pageText += str;
              if (item.hasEOL) pageText += "\n";
              lastY = y;
            });
            pages.push(pageText);
          }
          try {
            await task.destroy();
          } catch (e) {
            // 忽略销毁异常
          }
          const text = this.normalizeWhitespace(pages.join("\n"));
          if (text.replace(/\s/g, "").length >= 10) return text;
        } catch (error) {
          // pdf.js 解析失败时回退到内置轻量提取
        }
      }
      return this.extractPdfFallback(bytes);
    },

    async extractText(file) {
      const name = String(file?.name || "resume");
      const ext = (name.split(".").pop() || "").toLowerCase();
      if (ext === "txt") {
        const buffer = await file.arrayBuffer();
        return {
          text: this.normalizeWhitespace(this.decodeTextBuffer(buffer)),
          format: "txt",
        };
      }
      if (ext === "docx") {
        const buffer = await file.arrayBuffer();
        return { text: await this.extractFromDocx(buffer), format: "docx" };
      }
      if (ext === "doc") {
        const buffer = await file.arrayBuffer();
        return {
          text: this.extractLooseBinaryText(new Uint8Array(buffer)),
          format: "doc",
        };
      }
      if (ext === "pdf") {
        const buffer = await file.arrayBuffer();
        return { text: await this.extractFromPdf(buffer), format: "pdf" };
      }
      throw new Error("仅支持 PDF、Word（.doc / .docx）和 TXT 格式的简历");
    },
  };

  const ResumeAnalyzer = {
    SKILL_KEYWORDS: [
      "JavaScript", "TypeScript", "Java", "Python", "C++", "C#", "Go", "PHP",
      "Swift", "Kotlin", "Scala", "Rust", "SQL", "MySQL", "PostgreSQL", "Oracle",
      "MongoDB", "Redis", "HTML", "CSS", "Sass", "Vue", "React", "Angular",
      "Node.js", "Express", "Spring Boot", "Spring", "MyBatis", "Django", "Flask",
      "FastAPI", "Linux", "Docker", "Kubernetes", "Git", "Jenkins", "AWS",
      "Azure", "阿里云", "腾讯云", "Hadoop", "Spark", "Flink", "Hive", "Kafka",
      "Elasticsearch", "Nginx", "微服务", "分布式", "高并发", "机器学习", "深度学习",
      "NLP", "计算机视觉", "大模型", "LLM", "数据分析", "数据挖掘", "Excel",
      "Tableau", "Power BI", "Axure", "Figma", "Photoshop", "Premiere", "产品设计",
      "需求分析", "项目管理", "PMP", "Scrum", "敏捷", "新媒体", "SEO", "SEM",
      "电商运营", "内容运营", "用户运营", "市场营销", "财务会计", "CPA", "法务",
      "人力资源", "招聘", "绩效管理", "薪酬管理", "自动化测试", "Selenium",
      "JMeter", "接口测试", "UI设计", "交互设计", "用户体验", "Unity", "Unreal",
      "Android", "iOS", "Flutter", "小程序", "前端开发", "后端开发", "全栈",
      "数据结构", "算法", "计算机网络", "操作系统", "SolidWorks", "AutoCAD",
      "Verilog", "嵌入式", "单片机", "PLC", "机械设计", "电气工程", "土木工程",
    ],

    SECTION_TITLES: {
      education: ["教育背景", "教育经历", "学历背景", "Education"],
      experience: [
        "工作经历", "工作经验", "实习经历", "实习经验", "项目经历", "项目经验",
        "职业经历", "Work Experience", "Experience", "Projects",
      ],
      skills: ["专业技能", "核心技能", "技能特长", "技能清单", "个人技能", "Skills"],
      intent: ["求职意向", "期望岗位", "意向岗位", "应聘岗位", "目标岗位", "期望职位", "求职方向"],
    },

    escapeRegExp(text) {
      return String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    },

    extractSection(text, titles) {
      const lines = String(text || "").split("\n");
      const titlePattern = new RegExp(
        `^\\s*(?:[一二三四五六七八九十]+[、.．]\\s*)?(${titles
          .map((t) => this.escapeRegExp(t))
          .join("|")})\\s*[:：]?\\s*(.*)$`,
        "i"
      );
      const allTitleKeys = Object.values(this.SECTION_TITLES).flat();
      const anyTitlePattern = new RegExp(
        `^\\s*(?:[一二三四五六七八九十]+[、.．]\\s*)?(${allTitleKeys
          .map((t) => this.escapeRegExp(t))
          .join("|")})\\s*[:：]?`,
        "i"
      );
      for (let i = 0; i < lines.length; i++) {
        const match = lines[i].match(titlePattern);
        if (!match) continue;
        const collected = [];
        if (match[2] && match[2].trim()) collected.push(match[2].trim());
        for (let j = i + 1; j < lines.length && collected.length < 14; j++) {
          const line = lines[j].trim();
          if (!line) {
            if (collected.length > 0) break;
            continue;
          }
          if (anyTitlePattern.test(line)) break;
          if (line.length > 160) continue;
          collected.push(line);
        }
        if (collected.length) return collected.join("\n");
      }
      return "";
    },

    extractSkills(text) {
      const source = String(text || "");
      const strict = this.extractSection(source, this.SECTION_TITLES.skills);
      const found = [];
      this.SKILL_KEYWORDS.forEach((skill) => {
        const isAscii = /^[\x00-\x7F]+$/.test(skill);
        let matched = false;
        if (isAscii) {
          const regex = new RegExp(
            `(^|[^A-Za-z0-9+#.])${this.escapeRegExp(skill)}([^A-Za-z0-9+#.]|$)`,
            "i"
          );
          matched = regex.test(source);
        } else {
          matched = source.includes(skill);
        }
        if (matched) found.push(skill);
      });
      // 技能区块里的英文/中文短语补充（不在字典中的技能）
      if (strict) {
        strict
          .split(/[\n,，、;；|/]+/)
          .map((s) => s.replace(/^(熟练|掌握|熟悉|精通|了解|使用|具备)\s*/, "").trim())
          .filter((s) => s.length >= 2 && s.length <= 24)
          .forEach((token) => {
            if (found.length >= 18) return;
            const exists = found.some(
              (f) => f.toLowerCase() === token.toLowerCase()
            );
            if (!exists && /[A-Za-z\u4e00-\u9fa5]{2,}/.test(token)) {
              // 避免把整句描述当作技能
              if (token.length <= 14 && !/[，。；;]/.test(token)) {
                found.push(token);
              }
            }
          });
      }
      return Array.from(new Set(found)).slice(0, 16);
    },

    extractEducation(text, lines) {
      const source = String(text || "");
      const section = this.extractSection(source, this.SECTION_TITLES.education);
      const result = [];
      const pushLine = (raw) => {
        const line = String(raw || "").replace(/\s+/g, " ").trim();
        if (!line || line.length < 3 || line.length > 110) return;
        if (
          !/(大学|学院|学校|学历|本科|硕士|博士|研究生|大专|专科|学士|高中|中专|Bachelor|Master|PhD|Doctor|University|College|Institute)/i.test(
            line
          )
        ) {
          if (!/(\d{4}.*(毕业|入学|在读|Graduat))/i.test(line)) return;
        }
        if (result.includes(line)) return;
        result.push(line);
      };
      if (section) {
        section.split("\n").forEach((line) => {
          if (result.length < 5) pushLine(line);
        });
      }
      lines.forEach((line) => {
        if (result.length >= 6) return;
        const hasSchool =
          /([\u4e00-\u9fa5A-Za-z]{2,22}(大学|学院|学校|职业技术学院|技术学院))|((University|College|Institute)\b)/i.test(
            line
          );
        const hasDegree = /(博士|硕士|研究生|本科|学士|大专|专科|Master|Bachelor|PhD|Doctor)/i.test(
          line
        );
        if (
          hasSchool ||
          (hasDegree &&
            /(教育|学历|毕业|专业|GPA|在读|Education|Degree)/i.test(line))
        ) {
          pushLine(line);
        }
      });
      return result.slice(0, 6);
    },

    extractExperience(text, lines) {
      const source = String(text || "");
      const section = this.extractSection(source, this.SECTION_TITLES.experience);
      const result = [];
      const sectionTitlesRegex = new RegExp(
        `^\\s*(?:[一二三四五六七八九十]+[、.．]\\s*)?(${Object.values(
          this.SECTION_TITLES
        )
          .flat()
          .map((t) => this.escapeRegExp(t))
          .join("|")})\\s*[:：]?\\s*$`,
        "i"
      );
      if (section) {
        section.split("\n").forEach((raw) => {
          if (result.length >= 8) return;
          const line = raw.replace(/\s+/g, " ").trim();
          if (!line || line.length < 4 || line.length > 150) return;
          if (sectionTitlesRegex.test(line)) return;
          if (result.includes(line)) return;
          result.push(line);
        });
      }
      if (result.length < 2) {
        const expRegex = /(公司|集团|科技|银行|工作室|实验室|研究院|事务所|实习|负责|参与|主导|独立完成|项目)/;
        lines.forEach((line) => {
          if (result.length >= 6) return;
          if (line.length < 8 || line.length > 140) return;
          if (!expRegex.test(line)) return;
          if (/^(求职意向|期望|自我评价|教育背景|教育经历)/.test(line)) return;
          if (result.includes(line)) return;
          result.push(line);
        });
      }
      return result.slice(0, 8);
    },

    estimateYears(text) {
      const source = String(text || "");
      let months = 0;
      let ranges = 0;
      const now = new Date();
      const rangeRegex =
        /(\d{4})\s*[年.\-/]\s*(\d{1,2})?\s*[月]?\s*[-–—~至到]+\s*(至今|现在|Present|Now|Current|(\d{4})\s*[年.\-/]?\s*(\d{1,2})?)/gi;
      let match;
      while ((match = rangeRegex.exec(source)) && ranges < 20) {
        const startYear = parseInt(match[1], 10);
        const startMonth = parseInt(match[2] || "1", 10) || 1;
        let endYear;
        let endMonth;
        if (/^(至今|现在|Present|Now|Current)$/i.test(match[3])) {
          endYear = now.getFullYear();
          endMonth = now.getMonth() + 1;
        } else {
          endYear = parseInt(match[4], 10);
          endMonth = parseInt(match[5] || "1", 10) || 1;
        }
        if (startYear < 1990 || endYear < startYear) continue;
        const start = startYear * 12 + startMonth;
        const end = endYear * 12 + endMonth;
        const span = end - start;
        if (span > 0 && span < 40 * 12) {
          months += span;
          ranges++;
        }
      }
      if (months > 0) {
        return Math.min(35, Math.round((months / 12) * 10) / 10);
      }
      const yearMatch = source.match(
        /(\d+)\s*年(?:以上)?(?:的)?(?:工作|从业|开发|相关|实践)?经验/
      );
      if (yearMatch) return Math.min(35, parseInt(yearMatch[1], 10) || 0);
      return 0;
    },

    extractName(text) {
      const source = String(text || "");
      const labeled = source.match(
        /(?:姓名|Name)\s*[:：]\s*([\u4e00-\u9fa5·]{2,8}|[A-Za-z][A-Za-z .]{1,24})/i
      );
      if (labeled) return labeled[1].trim();
      const firstLine = source
        .split("\n")
        .map((l) => l.trim())
        .find((l) => l);
      if (firstLine && /^[\u4e00-\u9fa5·]{2,4}$/.test(firstLine)) {
        return firstLine;
      }
      return "";
    },

    extractTargetPositions(text) {
      const source = String(text || "");
      const positions = [];
      const intentSection = this.extractSection(
        source,
        this.SECTION_TITLES.intent
      );
      const lines = intentSection
        ? intentSection.split("\n")
        : source
            .split("\n")
            .filter((l) => /(求职意向|期望岗位|意向岗位|应聘岗位|目标岗位|期望职位)/.test(l));
      lines.forEach((line) => {
        const cleaned = line
          .replace(/^(求职意向|期望岗位|意向岗位|应聘岗位|目标岗位|期望职位|求职方向)\s*[:：]?\s*/, "")
          .trim();
        if (!cleaned) return;
        cleaned
          .split(/[、,，/|｜;；\s]+/)
          .map((s) => s.trim())
          .filter((s) => s.length >= 2 && s.length <= 20)
          .forEach((s) => {
            if (!positions.includes(s) && positions.length < 5) positions.push(s);
          });
      });
      return positions.slice(0, 5);
    },

    localAnalyze(text) {
      const source = String(text || "").replace(/\r/g, "");
      const lines = source.split("\n").map((l) => l.replace(/\s+/g, " ").trim());
      const skills = this.extractSkills(source);
      const education = this.extractEducation(source, lines);
      const experience = this.extractExperience(source, lines);
      const years = this.estimateYears(source);
      const name = this.extractName(source);
      const targetPositions = this.extractTargetPositions(source);
      const degreeMatch = source.match(
        /(博士|硕士|研究生|本科|学士|大专|专科|高中|中专|PhD|Doctor|Master|Bachelor)/i
      );
      const degree = degreeMatch ? degreeMatch[0] : "";
      const summaryParts = [];
      if (years > 0) summaryParts.push(`${years} 年相关经验`);
      else if (/应届|在校|实习/.test(source)) summaryParts.push("应届/实习背景");
      if (degree) summaryParts.push(degree);
      if (skills.length) summaryParts.push(`核心技能：${skills.slice(0, 5).join("、")}`);
      const summary = summaryParts.join(" · ").slice(0, 120);
      const highlights = [];
      if (skills.length) highlights.push(`核心技能：${skills.slice(0, 6).join("、")}`);
      if (education[0]) highlights.push(`教育背景：${education[0]}`);
      if (experience[0]) highlights.push(`经历亮点：${experience[0]}`);
      return {
        name,
        years,
        education,
        experience,
        skills,
        summary,
        targetPositions,
        highlights: highlights.slice(0, 4),
        source: "local",
        updatedAt: new Date().toISOString(),
      };
    },

    merge(localProfile, aiProfile) {
      const base = localProfile && typeof localProfile === "object" ? localProfile : {};
      const ai = aiProfile && typeof aiProfile === "object" ? aiProfile : {};
      const toStringList = (value, max, fallback) => {
        let list = [];
        if (Array.isArray(value)) {
          list = value
            .map((item) => {
              if (typeof item === "string") return item;
              if (item && typeof item === "object") {
                return Object.values(item).filter(Boolean).join(" ");
              }
              return String(item ?? "");
            })
            .map((s) => s.replace(/\s+/g, " ").trim())
            .filter(Boolean);
        } else if (typeof value === "string" && value.trim()) {
          list = value
            .split(/[\n；;]+/)
            .map((s) => s.replace(/\s+/g, " ").trim())
            .filter(Boolean);
        }
        list = Array.from(new Set(list)).slice(0, max);
        if (list.length) return list;
        const fb = Array.isArray(fallback) ? fallback.slice(0, max) : [];
        return fb;
      };

      const yearsValue = Number(ai.years ?? ai["工作年限"] ?? ai.experienceYears);
      const years = Number.isFinite(yearsValue) && yearsValue >= 0
        ? Math.min(35, yearsValue)
        : Number(base.years) || 0;

      return {
        name: String(ai.name ?? ai["姓名"] ?? base.name ?? "").trim().slice(0, 30),
        years,
        education: toStringList(ai.education ?? ai["教育背景"], 6, base.education),
        experience: toStringList(ai.experience ?? ai["工作经验"], 8, base.experience),
        skills: toStringList(ai.skills ?? ai["核心技能"], 16, base.skills),
        summary: String(ai.summary ?? ai["总结"] ?? base.summary ?? "").trim().slice(0, 160),
        targetPositions: toStringList(ai.targetPositions ?? ai["求职意向"], 5, base.targetPositions),
        highlights: toStringList(ai.highlights ?? ai["优势亮点"], 5, base.highlights),
        source: "ai",
        updatedAt: new Date().toISOString(),
      };
    },
  };

  const ResumeManager = {
    getAll() {
      if (!Array.isArray(state.resumeLibrary)) state.resumeLibrary = [];
      return state.resumeLibrary;
    },

    save() {
      try {
        localStorage.setItem(
          RESUME_STORAGE_KEY,
          JSON.stringify(this.getAll())
        );
      } catch (e) {
        throw new Error("本地存储空间不足，请删除部分简历后重试");
      }
    },

    findById(id) {
      return this.getAll().find((item) => item.id === id) || null;
    },

    getActiveResume() {
      const all = this.getAll();
      if (!all.length) return null;
      return all.find((item) => item.isDefault) || all[0];
    },

    add({ name, size = 0, type = "", format = "", text = "" }) {
      const all = this.getAll();
      if (all.length >= MAX_RESUME_COUNT) {
        throw new Error(`最多保存 ${MAX_RESUME_COUNT} 份简历，请先删除不用的简历`);
      }
      const fileName = String(name || "未命名简历").trim();
      if (all.some((item) => item.name.toLowerCase() === fileName.toLowerCase())) {
        throw new Error("已存在同名简历，请先删除后再上传");
      }
      const content = String(text || "").slice(0, MAX_RESUME_TEXT_LENGTH);
      const resume = {
        id: `res_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        name: fileName,
        size,
        type,
        format: format || (fileName.split(".").pop() || "").toLowerCase(),
        text: content,
        uploadedAt: new Date().toISOString(),
        isDefault: all.length === 0,
        profile: ResumeAnalyzer.localAnalyze(content),
        aiAnalyzed: false,
      };
      all.push(resume);
      state.resumeLibrary = all;
      this.save();
      return resume;
    },

    remove(id) {
      const all = this.getAll();
      const target = all.find((item) => item.id === id);
      if (!target) return false;
      const rest = all.filter((item) => item.id !== id);
      if (target.isDefault && rest.length) {
        rest[0].isDefault = true;
      }
      state.resumeLibrary = rest;
      this.save();
      return true;
    },

    setDefault(id) {
      const all = this.getAll();
      let found = false;
      all.forEach((item) => {
        item.isDefault = item.id === id;
        if (item.isDefault) found = true;
      });
      if (!found) return false;
      this.save();
      return true;
    },

    updateProfile(id, profile, aiAnalyzed = true) {
      const resume = this.findById(id);
      if (!resume) return null;
      resume.profile = profile;
      resume.aiAnalyzed = !!aiAnalyzed;
      resume.updatedAt = new Date().toISOString();
      this.save();
      return resume;
    },

    buildContext(resume) {
      if (!resume) return "";
      const p = resume.profile || {};
      const lines = [`简历文件：${resume.name}`];
      if (p.name) lines.push(`姓名：${p.name}`);
      if (p.years !== undefined && p.years !== null) {
        lines.push(`工作/实习年限：${p.years} 年`);
      }
      if (Array.isArray(p.education) && p.education.length) {
        lines.push(`教育背景：${p.education.slice(0, 3).join("；")}`);
      }
      if (Array.isArray(p.experience) && p.experience.length) {
        lines.push(`工作经验：${p.experience.slice(0, 5).join("；")}`);
      }
      if (Array.isArray(p.skills) && p.skills.length) {
        lines.push(`核心技能：${p.skills.slice(0, 15).join("、")}`);
      }
      if (Array.isArray(p.targetPositions) && p.targetPositions.length) {
        lines.push(`求职意向：${p.targetPositions.join("、")}`);
      }
      if (Array.isArray(p.highlights) && p.highlights.length) {
        lines.push(`优势亮点：${p.highlights.slice(0, 4).join("；")}`);
      }
      if (p.summary) lines.push(`简介：${p.summary}`);
      const hasStructured =
        (Array.isArray(p.skills) && p.skills.length) ||
        (Array.isArray(p.experience) && p.experience.length) ||
        (Array.isArray(p.education) && p.education.length);
      if (!hasStructured && resume.text) {
        lines.push(`简历原文节选：${resume.text.slice(0, 1200)}`);
      }
      return lines.join("\n").slice(0, 1600);
    },

    getContextForActive() {
      return this.buildContext(this.getActiveResume());
    },

    getJobTokens(jobTitle) {
      const title = String(jobTitle || "").toLowerCase();
      const tokens = new Set();
      const stopWords = [
        "工程师", "开发", "经理", "主管", "专员", "助理", "高级", "资深", "初级",
        "实习", "实习生", "岗位", "职位", "顾问", "专家", "总监", "负责人", "招聘",
        "急招", "双休", "五险一金", "包吃住", "应届", "校招", "社招",
      ];
      (title.match(/[a-z][a-z0-9+#.]{1,}/g) || []).forEach((token) => {
        if (token.length >= 2) tokens.add(token);
      });
      const cjkRuns = title.match(/[\u4e00-\u9fa5]{2,}/g) || [];
      cjkRuns.forEach((run) => {
        let cleaned = run;
        stopWords.forEach((word) => {
          cleaned = cleaned.split(word).join(" ");
        });
        cleaned
          .split(/\s+/)
          .filter((seg) => seg.length >= 2)
          .forEach((seg) => {
            if (seg.length <= 4) tokens.add(seg);
            for (let i = 0; i <= seg.length - 2; i++) {
              tokens.add(seg.slice(i, i + 2));
            }
          });
      });
      return Array.from(tokens);
    },

    matchForJob(jobTitle) {
      const all = this.getAll();
      if (!all.length) return null;
      const title = String(jobTitle || "").toLowerCase();
      if (!title) return this.getActiveResume();
      const tokens = this.getJobTokens(title);
      let best = null;
      let bestScore = 0;
      all.forEach((resume) => {
        const profile = resume.profile || {};
        let score = resume.isDefault ? 0.5 : 0;
        const fileStem = resume.name.replace(/\.[^.]+$/, "").toLowerCase();
        (profile.targetPositions || []).forEach((pos) => {
          const p = String(pos || "").toLowerCase();
          if (p && (title.includes(p) || p.includes(title))) score += 8;
          else if (p && tokens.some((t) => t.length >= 2 && p.includes(t))) score += 3;
        });
        (profile.skills || []).forEach((skill) => {
          const s = String(skill || "").toLowerCase();
          if (s.length >= 2 && title.includes(s)) score += 4;
        });
        (profile.experience || []).forEach((exp) => {
          const e = String(exp || "").toLowerCase();
          if (tokens.some((t) => t.length >= 2 && e.includes(t))) score += 1;
        });
        tokens.forEach((token) => {
          if (token.length >= 2 && fileStem.includes(token)) score += 2;
        });
        if (score > bestScore) {
          best = resume;
          bestScore = score;
        }
      });
      return bestScore > 1 ? best : this.getActiveResume();
    },
  };

  // ==================== HR 拒绝识别 ====================
  const RejectionDetector = {
    positiveGuards: [
      /(如果|要是|若|假如).{0,8}(觉得|认为|感觉)?不合适.{0,18}(可以|再|随时|告诉|沟通|调整|推荐|商量|看看|联系)/,
      /不合适(的话)?(我们|咱们)?(可以|请|再|随时|直接){0,4}(沟通|调整|商量|推荐|看看|告诉我|联系)/,
      /没有不合适/,
      /不是不合适/,
      /合不合适/,
      /是否合适/,
    ],
    rejectedPatterns: [
      /(不太|不)合适/,
      /不(太)?符合/,
      /不(太)?匹配/,
      /岗位不匹配/,
      /暂(时)?不(太)?考虑/,
      /不考虑了/,
      /已(经)?招满|招满了?|招满员|名额已满|人员已满|已满员/,
      /已(经)?招到|招到人了?|已经有人了?|已找到合适/,
      /岗位已(关闭|下线|停招|下架)|职位已(关闭|下线|停招|下架)|停止招聘|暂停招聘|暂不招聘|岗位关闭|职位关闭/,
      /暂(时)?不需要|不需要了|不太需要/,
      /没有(合适|匹配)的?(岗位|职位|人选)?/,
      /暂无(合适|匹配)/,
      /(经验|背景|资历|学历|技能).{0,8}(不足|不符|不够|欠缺|不匹配)/,
      /(不太|不)适合/,
      /祝(您)?(早日|尽快)?找到(心仪|合适|满意|理想)/,
      /祝(您)?求职顺利/,
      /(无法|不能)安排/,
      /(抱歉|不好意思|遗憾).{0,14}(不合适|不考虑|招满|不符合|已经招到|不太适合|无法安排|暂无|不需要)/,
      /感谢(您的)?(关注|投递|认可).{0,14}(暂|不|遗憾|祝)/,
      /not\s+a\s+match/i,
      /not\s+suitable/i,
      /position\s+(is\s+)?filled/i,
      /already\s+filled/i,
      /no\s+longer\s+(hiring|available|recruiting)/i,
    ],
    declinedPatterns: [
      /保持联系/,
      /以后有机会|有机会再|有机会的话|后续有机会|后续再联系|后续有需要|有需要再联系|有合适的机会/,
      /暂时没有合适|暂无合适岗位|目前没有合适/,
      /以后再说|再看看/,
      /纳入人才库|人才库|储备/,
      /先不考虑/,
    ],

    detect(text) {
      const original = String(text || "")
        .replace(/[\u200B-\u200D\uFEFF]/g, "")
        .replace(/\s+/g, " ")
        .trim();
      const compact = original.replace(/[\s\u3000]/g, "");
      if (!compact) return { rejected: false };
      if (/[?？]$/.test(compact)) return { rejected: false };
      for (const guard of this.positiveGuards) {
        if (guard.test(compact) || guard.test(original)) {
          return { rejected: false };
        }
      }
      for (const pattern of this.rejectedPatterns) {
        const matched = original.match(pattern) || compact.match(pattern);
        if (matched) {
          return {
            rejected: true,
            type: "hr_rejected",
            category: "rejected",
            keyword: matched[0],
            reason: `命中拒绝关键词「${matched[0]}」`,
          };
        }
      }
      for (const pattern of this.declinedPatterns) {
        const matched = original.match(pattern) || compact.match(pattern);
        if (matched) {
          return {
            rejected: true,
            type: "decline",
            category: "declined",
            keyword: matched[0],
            reason: `命中婉拒关键词「${matched[0]}」`,
          };
        }
      }
      return { rejected: false };
    },
  };


  // ==================== 投递数据 / 已投递公司本地缓存 ====================
  const ApplicationStore = {
    nowIso() {
      return new Date().toISOString();
    },

    dateKey(value) {
      const d = value instanceof Date ? value : new Date(value);
      if (!Number.isFinite(d.getTime())) return "";
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, "0");
      const day = String(d.getDate()).padStart(2, "0");
      return `${y}-${m}-${day}`;
    },

    todayKey() {
      return this.dateKey(new Date());
    },

    loadRecords() {
      const records = getStoredJSON(APPLY_RECORDS_KEY, []);
      return Array.isArray(records)
        ? records.filter((r) => r && typeof r === "object")
        : [];
    },

    saveRecords(records) {
      const trimmed = Array.isArray(records)
        ? records.slice(-MAX_APPLY_RECORDS)
        : [];
      try {
        localStorage.setItem(APPLY_RECORDS_KEY, JSON.stringify(trimmed));
      } catch (e) {
        try {
          localStorage.setItem(
            APPLY_RECORDS_KEY,
            JSON.stringify(trimmed.slice(-300))
          );
        } catch (e2) {
          // 忽略存储异常
        }
      }
      return trimmed;
    },

    normalizeCompany(name) {
      return String(name || "")
        .toLowerCase()
        .replace(/[\s（）()【】\[\]·•,，.。;；:：\-_/\\]/g, "")
        .replace(/(有限责任公司|股份有限公司|有限公司|集团有限公司|集团|公司)$/g, "");
    },

    normalizeTitle(title) {
      return String(title || "")
        .replace(/\s+/g, "")
        .toLowerCase();
    },

    normalizeLocation(location) {
      const first = String(location || "")
        .trim()
        .split(/[·•\s,，/\-]/)[0];
      return first.replace(/市$/, "").trim();
    },

    loadAppliedMap() {
      const map = getStoredJSON(APPLIED_COMPANIES_KEY, {});
      if (!map || typeof map !== "object" || Array.isArray(map)) return {};
      return map;
    },

    saveAppliedMap(map) {
      const keys = Object.keys(map);
      if (keys.length > 3000) {
        keys.sort((a, b) =>
          String(map[a]?.appliedAt || "").localeCompare(
            String(map[b]?.appliedAt || "")
          )
        );
        keys
          .slice(0, keys.length - 3000)
          .forEach((key) => delete map[key]);
      }
      try {
        localStorage.setItem(APPLIED_COMPANIES_KEY, JSON.stringify(map));
      } catch (e) {
        // 忽略存储异常
      }
    },

    isCompanyApplied(company) {
      const key = this.normalizeCompany(company);
      if (!key) return false;
      return !!this.loadAppliedMap()[key];
    },

    markCompanyApplied(company, info = {}) {
      const key = this.normalizeCompany(company);
      if (!key) return;
      const map = this.loadAppliedMap();
      if (!map[key]) {
        map[key] = {
          company: String(company || "").trim(),
          jobTitle: String(info.title || "").trim(),
          appliedAt: info.appliedAt || this.nowIso(),
        };
        this.saveAppliedMap(map);
      }
    },

    clearAppliedCache() {
      try {
        localStorage.removeItem(APPLIED_COMPANIES_KEY);
      } catch (e) {
        // 忽略存储异常
      }
    },

    getAppliedCount() {
      return Object.keys(this.loadAppliedMap()).length;
    },

    recordApplication({
      jobId = "",
      title = "",
      company = "",
      location = "",
      salary = "",
      hrName = "",
      source = "apply",
      appliedAt,
    } = {}) {
      if (!title && !company && !jobId) return null;
      const records = this.loadRecords();
      const now = appliedAt || this.nowIso();
      const companyKey = this.normalizeCompany(company);
      const titleKey = this.normalizeTitle(title);
      let record = records.find(
        (r) =>
          (jobId && r.jobId === jobId) ||
          (companyKey &&
            r.companyKey === companyKey &&
            titleKey &&
            this.normalizeTitle(r.title) === titleKey)
      );
      if (record) {
        if (!record.appliedAt) record.appliedAt = now;
        record.times = (record.times || 1) + 1;
      } else {
        record = {
          id: `rec_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          jobId: String(jobId || ""),
          title: String(title || "").trim(),
          company: String(company || "").trim(),
          companyKey,
          location: String(location || "").trim(),
          salary: String(salary || "").trim(),
          hrName: String(hrName || "").trim(),
          status: "applied",
          source,
          appliedAt: now,
          createdAt: now,
          times: 1,
          replyCount: 0,
          resumeSent: false,
          inviteInterview: false,
        };
        records.push(record);
      }
      this.saveRecords(records);
      if (company) {
        this.markCompanyApplied(company, { title, appliedAt: now });
      }
      return record;
    },

    findRecord(records, { company, hrKey, hrName } = {}) {
      const companyKey = this.normalizeCompany(company);
      if (companyKey) {
        for (let i = records.length - 1; i >= 0; i--) {
          if (records[i].companyKey === companyKey) return records[i];
        }
        for (let i = records.length - 1; i >= 0; i--) {
          const rk = records[i].companyKey;
          if (rk && (rk.includes(companyKey) || companyKey.includes(rk))) {
            return records[i];
          }
        }
      }
      if (hrKey) {
        for (let i = records.length - 1; i >= 0; i--) {
          if (records[i].hrKey === hrKey) return records[i];
        }
      }
      return null;
    },

    ensureChatRecord({ company = "", hrName = "", hrKey = "", jobTitle = "" } = {}) {
      const records = this.loadRecords();
      let record = this.findRecord(records, { company, hrKey, hrName });
      if (!record) {
        const now = this.nowIso();
        record = {
          id: `rec_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          jobId: "",
          title: String(jobTitle || "").trim(),
          company: String(company || "").trim(),
          companyKey: this.normalizeCompany(company),
          location: "",
          salary: "",
          hrName: String(hrName || "").trim(),
          hrKey: String(hrKey || ""),
          status: "replied",
          source: "chat",
          appliedAt: "",
          createdAt: now,
          times: 0,
          replyCount: 0,
          resumeSent: false,
          inviteInterview: false,
        };
        records.push(record);
        this.saveRecords(records);
      }
      return { records, record };
    },

    applyJudgment({
      company = "",
      hrKey = "",
      hrName = "",
      jobTitle = "",
      judgment,
      message = "",
    } = {}) {
      if (!judgment) return null;
      const { records, record } = this.ensureChatRecord({
        company,
        hrKey,
        hrName,
        jobTitle,
      });
      const now = this.nowIso();
      record.hrKey = hrKey || record.hrKey || "";
      record.hrName = record.hrName || hrName || "";
      if (!record.title && jobTitle) record.title = String(jobTitle).trim();
      record.lastContactAt = now;
      record.lastMessage = String(message || "")
        .replace(/\s+/g, " ")
        .slice(0, 160);
      record.lastJudgment = {
        status: judgment.status,
        inviteInterview: !!judgment.inviteInterview,
        sendResume: !!judgment.sendResume,
        reason: judgment.reason || "",
        reply: judgment.reply || "",
        at: now,
      };
      record.replyCount = (record.replyCount || 0) + 1;

      if (judgment.status === "hr_rejected") {
        record.status = "rejected";
        record.rejectedAt = now;
        record.repliedAt = record.repliedAt || now;
        record.rejectReason = judgment.reason || "";
      } else if (judgment.status === "decline") {
        record.status = "declined";
        record.declinedAt = now;
        record.repliedAt = record.repliedAt || now;
        record.declineReason = judgment.reason || "";
      } else {
        record.repliedAt = record.repliedAt || now;
        if (judgment.inviteInterview) {
          record.inviteInterview = true;
          record.interviewAt = now;
        }
        if (
          !record.status ||
          record.status === "applied" ||
          record.status === "replied"
        ) {
          record.status = judgment.inviteInterview ? "interview" : "replied";
        }
      }
      this.saveRecords(records);
      return record;
    },

    recordRejection({
      company = "",
      hrKey = "",
      hrName = "",
      jobTitle = "",
      reason = "",
      message = "",
      type = "hr_rejected",
    } = {}) {
      const { records, record } = this.ensureChatRecord({
        company,
        hrKey,
        hrName,
        jobTitle,
      });
      const now = this.nowIso();
      record.hrKey = hrKey || record.hrKey || "";
      record.hrName = record.hrName || hrName || "";
      if (!record.title && jobTitle) record.title = String(jobTitle).trim();
      record.lastContactAt = now;
      record.repliedAt = record.repliedAt || now;
      record.lastMessage = String(message || "")
        .replace(/\s+/g, " ")
        .slice(0, 160);
      record.replyCount = (record.replyCount || 0) + 1;
      record.lastJudgment = {
        status: type,
        inviteInterview: false,
        sendResume: false,
        reason: reason || "",
        reply: "",
        at: now,
      };
      if (type === "decline") {
        record.status = "declined";
        record.declinedAt = now;
        record.declineReason = reason || "";
      } else {
        record.status = "rejected";
        record.rejectedAt = now;
        record.rejectReason = reason || "";
      }
      this.saveRecords(records);
      return record;
    },

    markResumeSent({ company = "", hrKey = "", hrName = "", jobTitle = "" } = {}) {
      const records = this.loadRecords();
      const record = this.findRecord(records, { company, hrKey, hrName });
      if (!record) return null;
      record.resumeSent = true;
      record.resumeSentAt = this.nowIso();
      record.hrKey = hrKey || record.hrKey || "";
      if (!record.title && jobTitle) record.title = String(jobTitle).trim();
      this.saveRecords(records);
      return record;
    },

    markRead({ company = "", hrKey = "", hrName = "", jobTitle = "" } = {}) {
      const records = this.loadRecords();
      const record = this.findRecord(records, { company, hrKey, hrName });
      if (!record) return null;
      if (record.readAt) return record;
      const now = this.nowIso();
      record.readAt = now;
      if (!record.title && jobTitle) record.title = String(jobTitle).trim();
      record.hrKey = record.hrKey || hrKey || "";
      record.hrName = record.hrName || hrName || "";
      this.saveRecords(records);
      return record;
    },

    markConversationEnded(hrKey, status = "hr_rejected", reason = "") {
      if (!hrKey) return;
      const map = getStoredJSON(ENDED_HRS_KEY, {});
      const safeMap =
        map && typeof map === "object" && !Array.isArray(map) ? map : {};
      safeMap[hrKey] = {
        status,
        reason: String(reason || "").slice(0, 120),
        endedAt: this.nowIso(),
      };
      const keys = Object.keys(safeMap);
      if (keys.length > 1000) {
        keys.sort((a, b) =>
          String(safeMap[a]?.endedAt || "").localeCompare(
            String(safeMap[b]?.endedAt || "")
          )
        );
        keys
          .slice(0, keys.length - 1000)
          .forEach((key) => delete safeMap[key]);
      }
      try {
        localStorage.setItem(ENDED_HRS_KEY, JSON.stringify(safeMap));
      } catch (e) {
        // 忽略存储异常
      }
    },

    isConversationEnded(hrKey) {
      if (!hrKey) return false;
      const map = getStoredJSON(ENDED_HRS_KEY, {});
      return !!(map && typeof map === "object" && !Array.isArray(map) && map[hrKey]);
    },

    clearEndedConversations() {
      try {
        localStorage.removeItem(ENDED_HRS_KEY);
      } catch (e) {
        // 忽略存储异常
      }
    },

    clearRecords() {
      try {
        localStorage.removeItem(APPLY_RECORDS_KEY);
      } catch (e) {
        // 忽略存储异常
      }
    },

    getStats(days = 14) {
      const records = this.loadRecords();
      const todayKey = this.todayKey();
      const now = new Date();
      const byStatus = {
        applied: 0,
        replied: 0,
        interview: 0,
        rejected: 0,
        declined: 0,
      };
      records.forEach((r) => {
        const key = byStatus[r.status] !== undefined ? r.status : "applied";
        byStatus[key]++;
      });

      const hasReplied = (r) =>
        !!r.repliedAt ||
        (r.replyCount || 0) > 0 ||
        ["replied", "interview", "rejected", "declined"].includes(r.status);
      const replied = records.filter(hasReplied).length;
      const noReplyRecords = records.filter((r) => !hasReplied(r));
      const noReply = noReplyRecords.length;
      const readNoReply = noReplyRecords.filter((r) => !!r.readAt).length;
      const interview = records.filter(
        (r) => r.inviteInterview || r.interviewAt || r.status === "interview"
      ).length;

      const trend = [];
      for (let i = days - 1; i >= 0; i--) {
        const d = new Date(
          now.getFullYear(),
          now.getMonth(),
          now.getDate() - i
        );
        const key = this.dateKey(d);
        trend.push({
          key,
          label: `${String(d.getMonth() + 1).padStart(2, "0")}-${String(
            d.getDate()
          ).padStart(2, "0")}`,
          count: records.filter(
            (r) => this.dateKey(r.appliedAt || r.createdAt) === key
          ).length,
          isToday: key === todayKey,
        });
      }

      const today = trend.length ? trend[trend.length - 1].count : 0;
      const last7Start = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate() - 6
      ).getTime();
      const last7 = records.filter((r) => {
        const t = new Date(r.appliedAt || r.createdAt).getTime();
        return Number.isFinite(t) && t >= last7Start;
      }).length;

      const groupTop = (getter, fallback) => {
        const map = new Map();
        records.forEach((r) => {
          const name = String(getter(r) || "").trim() || fallback;
          map.set(name, (map.get(name) || 0) + 1);
        });
        return Array.from(map.entries())
          .map(([name, count]) => ({ name, count }))
          .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
          .slice(0, 6);
      };

      const byTitle = groupTop((r) => r.title, "未知岗位");
      const byLocation = groupTop(
        (r) => this.normalizeLocation(r.location),
        "未知地区"
      );
      const statusList = [
        { key: "applied", name: "已投递", count: byStatus.applied },
        { key: "replied", name: "已回复", count: byStatus.replied },
        { key: "interview", name: "约面试", count: byStatus.interview },
        { key: "rejected", name: "已拒绝", count: byStatus.rejected },
        { key: "declined", name: "已婉拒", count: byStatus.declined },
      ];

      return {
        total: records.length,
        today,
        last7,
        replied,
        noReply,
        readNoReply,
        interview,
        rejected: byStatus.rejected + byStatus.declined,
        rejectedOnly: byStatus.rejected,
        declinedOnly: byStatus.declined,
        byStatus,
        statusList,
        trend,
        byTitle,
        byLocation,
        appliedCompanies: this.getAppliedCount(),
      };
    },

    toCSV(records) {
      const statusText = {
        applied: "已投递",
        replied: "已回复",
        interview: "约面试",
        rejected: "已拒绝",
        declined: "已婉拒",
      };
      const esc = (value) => `"${String(value ?? "").replace(/"/g, '""')}"`;
      const header = [
        "投递时间",
        "岗位",
        "公司",
        "地区",
        "薪资",
        "状态",
        "是否约面试",
        "是否发送简历",
        "HR",
        "最近判断",
        "判断依据",
      ];
      const rows = (Array.isArray(records) ? records : this.loadRecords()).map(
        (r) => [
          Core.formatTime(r.appliedAt || r.createdAt),
          r.title || "",
          r.company || "",
          r.location || "",
          r.salary || "",
          statusText[r.status] || r.status || "已投递",
          r.inviteInterview ? "是" : "否",
          r.resumeSent ? "是" : "否",
          r.hrName || "",
          r.lastJudgment?.status || "",
          r.lastJudgment?.reason || "",
        ]
      );
      return (
        "\ufeff" +
        [header, ...rows].map((row) => row.map(esc).join(",")).join("\r\n")
      );
    },
  };

  // ==================== 智联官方经验 / 学历标签过滤 ====================
  const OfficialFilter = {
    // 经验等级与 智联官方分类一一对应，等级不高于求职者自身条件的岗位才保留
    EXPERIENCE_LEVEL: {
      "在校/应届": 0,
      "1年以内": 1,
      "1-3年": 2,
      "3-5年": 3,
      "5-10年": 4,
      "10年以上": 5,
    },
    EDUCATION_RANK: {
      高中: 3,
      大专: 4,
      本科: 5,
      硕士: 6,
      博士: 7,
    },

    getUserExperienceLevel(preference) {
      return this.EXPERIENCE_LEVEL[preference] !== undefined
        ? this.EXPERIENCE_LEVEL[preference]
        : null;
    },

    getUserEducationRank(preference) {
      return this.EDUCATION_RANK[preference] !== undefined
        ? this.EDUCATION_RANK[preference]
        : null;
    },

    getCardTags(card, apiInfo) {
      const tags = [];
      if (card && typeof card.querySelectorAll === "function") {
        card
          .querySelectorAll(
            ".tag-list li, .job-info .tag-list li, .job-card-body .tag-list li, [class*='tag-list'] li, .job-card__skill-tag"
          )
          .forEach((li) => {
            const text = (li.textContent || "").trim();
            if (text && text.length <= 20) tags.push(text);
          });
      }
      if (apiInfo) {
        if (Array.isArray(apiInfo.jobLabels)) {
          apiInfo.jobLabels.forEach((label) => {
            const text = String(label || "").trim();
            if (text) tags.push(text);
          });
        } else if (typeof apiInfo.jobLabels === "string" && apiInfo.jobLabels) {
          tags.push(apiInfo.jobLabels);
        }
        if (apiInfo.experienceText) tags.push(String(apiInfo.experienceText));
        if (apiInfo.educationText) tags.push(String(apiInfo.educationText));
      }
      return tags;
    },

    parseExperience(tags) {
      const joined = tags.join(" ");
      if (/在校|应届/.test(joined)) {
        return { label: "在校/应届", level: 0, minYears: 0 };
      }
      if (/经验不限|不限经验|无经验/.test(joined)) {
        return { label: "经验不限", level: 0, minYears: 0 };
      }
      if (/1\s*年以内|一年以内/.test(joined)) {
        return { label: "1年以内", level: 1, minYears: 0 };
      }
      const range = joined.match(/(\d+)\s*[-~—–至到]\s*(\d+)\s*年/);
      if (range) {
        const minYears = parseInt(range[1], 10) || 0;
        const level = minYears >= 10 ? 5 : minYears >= 5 ? 4 : minYears >= 3 ? 3 : 2;
        return { label: range[0], level, minYears };
      }
      const above = joined.match(/(\d+)\s*年(?:及|或)?以上/);
      if (above) {
        const minYears = parseInt(above[1], 10) || 0;
        const level = minYears >= 10 ? 5 : minYears >= 5 ? 4 : minYears >= 3 ? 3 : minYears >= 1 ? 2 : 1;
        return { label: above[0], level, minYears };
      }
      return null;
    },

    parseEducation(tags) {
      const joined = tags.join(" ");
      if (/学历不限|不限学历/.test(joined)) {
        return { label: "学历不限", rank: 0 };
      }
      const rules = [
        [/博士/, "博士", 7],
        [/硕士|研究生/, "硕士", 6],
        [/本科|学士/, "本科", 5],
        [/大专|专科|高职/, "大专", 4],
        [/高中/, "高中", 3],
        [/中专|中技/, "中专/中技", 2],
        [/初中/, "初中及以下", 1],
      ];
      for (const [regex, label, rank] of rules) {
        if (regex.test(joined)) return { label, rank };
      }
      return null;
    },

    matchCard(card, apiInfo, experiencePreference, educationPreference) {
      const expPref =
        experiencePreference && experiencePreference !== "不限"
          ? experiencePreference
          : "";
      const eduPref =
        educationPreference && educationPreference !== "不限"
          ? educationPreference
          : "";
      if (!expPref && !eduPref) return { match: true };

      const tags = this.getCardTags(card, apiInfo);
      if (!tags.length) return { match: true };

      if (expPref) {
        const exp = this.parseExperience(tags);
        const userLevel = this.getUserExperienceLevel(expPref);
        if (exp && userLevel !== null && exp.level > userLevel) {
          return {
            match: false,
            reason: `经验要求「${exp.label}」高于你的经验「${expPref}」（官方筛选）`,
          };
        }
      }

      if (eduPref) {
        const edu = this.parseEducation(tags);
        const userRank = this.getUserEducationRank(eduPref);
        if (edu && userRank !== null && edu.rank > userRank) {
          return {
            match: false,
            reason: `学历要求「${edu.label}」高于你的学历「${eduPref}」（官方筛选）`,
          };
        }
      }

      return { match: true };
    },
  };

  // 智联官方弹窗守护：自动关闭“继续沟通 / 留在此页 / 每日沟通上限”弹窗，避免点击按钮被带到聊天页
  // ==================== 运行增强：桌面通知 / 风控分级 / 人工接管 / 跨城市任务队列 / 智能排序 ====================
  const NotifyCenter = {
    audioCtx: null,
    platformName() {
      return typeof BRAND !== "undefined" && BRAND.name ? BRAND.name : "海投助手";
    },
    notificationsEnabled() {
      try {
        if (typeof settings !== "undefined" && settings.desktopNotify === false) return false;
        if (typeof state !== "undefined" && state.settings && state.settings.desktopNotify === false) return false;
      } catch (e) {
        // 忽略设置读取异常
      }
      return true;
    },
    async requestPermission() {
      if (!this.notificationsEnabled()) return "disabled";
      try {
        if (typeof Notification === "undefined") return "unsupported";
        if (Notification.permission === "granted") return "granted";
        if (Notification.permission === "denied") return "denied";
        if (typeof Notification.requestPermission !== "function") return "unsupported";
        const result = await Notification.requestPermission();
        return result || "default";
      } catch (e) {
        return "unsupported";
      }
    },
    playTone(level = "info") {
      if (!this.notificationsEnabled()) return;
      try {
        const AudioCtor =
          window.AudioContext || window.webkitAudioContext || null;
        if (!AudioCtor) return;
        if (!this.audioCtx) this.audioCtx = new AudioCtor();
        const ctx = this.audioCtx;
        if (ctx.state === "suspended" && typeof ctx.resume === "function") {
          ctx.resume().catch(() => {});
        }
        const beeps = level === "critical" || level === "high" ? 2 : 1;
        for (let i = 0; i < beeps; i++) {
          const startAt = ctx.currentTime + i * 0.24;
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = "sine";
          osc.frequency.setValueAtTime(
            level === "critical" ? 980 : level === "high" ? 820 : 660,
            startAt
          );
          gain.gain.setValueAtTime(0.0001, startAt);
          gain.gain.exponentialRampToValueAtTime(0.09, startAt + 0.02);
          gain.gain.exponentialRampToValueAtTime(0.0001, startAt + 0.18);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(startAt);
          osc.stop(startAt + 0.2);
        }
      } catch (e) {
        // 浏览器未授权音频播放时静默忽略
      }
    },
    notify(title, body = "", options = {}) {
      const safeTitle = String(title || this.platformName());
      const safeBody = String(body || "");
      if (options.toast !== false && typeof showNotification === "function") {
        const toastText = safeBody
          ? `${safeTitle}：${safeBody}`
          : safeTitle;
        showNotification(
          toastText.length > 120 ? `${toastText.slice(0, 117)}...` : toastText,
          options.type || (options.level === "critical" ? "error" : "info")
        );
      }
      if (!this.notificationsEnabled()) return false;
      if (options.sound !== false) this.playTone(options.level || "info");
      try {
        if (typeof Notification === "undefined") return false;
        if (Notification.permission !== "granted") return false;
        const notification = new Notification(safeTitle, {
          body: safeBody,
          tag: options.tag || "vah-haitou-run",
          renotify: true,
          icon: `${location.origin}/favicon.ico`,
        });
        notification.onclick = () => {
          try {
            window.focus();
            notification.close();
          } catch (e) {
            // 忽略
          }
        };
        return true;
      } catch (e) {
        return false;
      }
    },
  };

  const RiskControl = {
    cooldownMs: 5 * 60 * 1000,
    tokenSeq: 0,
    timer: null,
    lastKey: "",
    lastKeyAt: 0,
    ownSelectors:
      "#boss-pro-panel, #boss-mini-icon, #boss-settings-dialog, #boss-activation-dialog, #boss-modal-backdrop, #letter-overlay, #guide-tooltip, #guide-overlay, .bhp-modal, .bhp-welcome-overlay, .bhp-toast-stack, .bhp-mini-icon, .bhp-panel",
    toastSelectors: [
      '[class*="toast"]',
      '[class*="Toast"]',
      '[class*="tip"]',
      '[class*="Tip"]',
      '[class*="message"]',
      '[class*="Message"]',
      '[class*="msg"]',
      '[class*="Msg"]',
      '[class*="notice"]',
      '[class*="Notice"]',
      '[class*="alert"]',
      '[class*="Alert"]',
      '[class*="warn"]',
      '[class*="Warn"]',
      '[role="alert"]',
      '[role="status"]',
      '[id*="toast"]',
      '[id*="tip"]',
      '[id*="message"]',
    ],
    challengeSelectors: [
      'iframe[src*="captcha"]',
      'iframe[src*="verify"]',
      'iframe[src*="geetest"]',
      'iframe[src*="yidun"]',
      ".geetest_panel",
      ".geetest_popup",
      ".geetest_holder",
      ".yidun_popup",
      ".yidun_panel",
      ".yidun_modal",
      "#nc_1_wrapper",
      ".nc-container",
      ".nc_wrapper",
      "#captcha",
      ".captcha",
      '[class*="captcha"]',
      '[id*="captcha"]',
      '[class*="slider-verify"]',
      '[class*="slide-verify"]',
      '[class*="verify-slider"]',
      '[class*="secsdk-captcha"]',
    ],
    normalize(text) {
      return String(text || "").replace(/\s+/g, "");
    },
    shortText(text, max = 80) {
      const cleaned = String(text || "").replace(/\s+/g, " ").trim();
      return cleaned.length > max ? `${cleaned.slice(0, max - 1)}…` : cleaned;
    },
    platformLabel() {
      return typeof BRAND !== "undefined" && BRAND.name && BRAND.name.includes("BOSS")
        ? "BOSS"
        : "智联";
    },
    classify(text) {
      const raw = String(text || "").trim();
      const t = this.normalize(raw);
      const none = { level: "none", label: "", autoResume: false };
      if (!t) return none;
      if (
        /验证码|安全验证|人机验证|滑块验证|拖动滑块|请完成.{0,8}验证|完成.{0,4}验证后|行为验证|身份验证|拼图验证/.test(
          t
        )
      ) {
        return { level: "captcha", label: "安全验证/验证码", autoResume: false };
      }
      if (
        /账号异常|账户异常|帐号异常|账号存在风险|账户存在风险|帐号存在风险|访问受限|限制访问|账号受限|账户受限|系统检测到.{0,10}(?:异常|风险)|操作存在风险|存在异常操作|环境异常|登录异常|扫码验证|请使用.{0,6}APP.{0,8}(?:验证|扫码)/.test(
          t
        )
      ) {
        return { level: "security", label: "账号安全风控", autoResume: false };
      }
      if (
        /(?:今日|今天|当日|本日).{0,10}(?:上限|已用完|用完|次数用完|达到上限)|(?:沟通|打招呼|投递|申请|联系).{0,10}(?:上限|已用完|用完|次数用完|达上限)|(?:上限|已用完|用完).{0,10}(?:沟通|打招呼|投递|申请|联系)|明天再试|明日再试|今日.{0,6}次数已用完/.test(
          t
        )
      ) {
        return { level: "daily_limit", label: "每日上限", autoResume: false };
      }
      if (
        /(?:操作|请求|访问|点击|发送|沟通|频率).{0,8}频繁|频繁.{0,6}(?:操作|请求|访问|点击|发送|沟通)|过于频繁|稍后再试|休息.{0,6}再试|歇一会|慢一点|太快了|访问过快/.test(
          t
        )
      ) {
        return { level: "cooldown", label: "临时操作频繁", autoResume: true };
      }
      return none;
    },
    isRiskText(text) {
      return this.classify(text).level !== "none";
    },
    isOwnElement(el) {
      if (!el || !el.closest) return false;
      try {
        return !!el.closest(this.ownSelectors);
      } catch (e) {
        return false;
      }
    },
    isVisible(el, minWidth = 24, minHeight = 16) {
      if (!el || !el.isConnected || !el.getBoundingClientRect) return false;
      try {
        const style = window.getComputedStyle(el);
        if (
          style.display === "none" ||
          style.visibility === "hidden" ||
          style.visibility === "collapse" ||
          parseFloat(style.opacity) === 0
        ) {
          return false;
        }
        const rect = el.getBoundingClientRect();
        if (rect.width < minWidth || rect.height < minHeight) return false;
        return (
          rect.bottom > 0 &&
          rect.right > 0 &&
          rect.top < window.innerHeight &&
          rect.left < window.innerWidth
        );
      } catch (e) {
        return false;
      }
    },
    detectChallenge() {
      try {
        for (const selector of this.challengeSelectors) {
          let nodes;
          try {
            nodes = document.querySelectorAll(selector);
          } catch (e) {
            continue;
          }
          for (const el of nodes) {
            if (this.isOwnElement(el) || !this.isVisible(el, 50, 24)) continue;
            const text = this.normalize(
              el.innerText ||
                el.textContent ||
                el.getAttribute?.("title") ||
                el.getAttribute?.("aria-label") ||
                ""
            );
            return {
              selector,
              text: text && text.length <= 60 ? text : "请完成安全验证",
            };
          }
        }
        const textSelectors = [
          '[role="dialog"]',
          '[role="alertdialog"]',
          '[class*="dialog"]',
          '[class*="Dialog"]',
          '[class*="modal"]',
          '[class*="Modal"]',
          '[class*="captcha"]',
          '[class*="verify"]',
        ];
        const seen = new Set();
        for (const selector of textSelectors) {
          let nodes;
          try {
            nodes = document.querySelectorAll(selector);
          } catch (e) {
            continue;
          }
          for (const el of nodes) {
            if (seen.has(el)) continue;
            seen.add(el);
            if (this.isOwnElement(el) || !this.isVisible(el, 120, 50)) continue;
            const text = this.normalize(el.innerText || el.textContent || "");
            if (!text || text.length > 160) continue;
            if (
              /验证码|安全验证|人机验证|拖动滑块|请完成.{0,8}验证|行为验证/.test(
                text
              )
            ) {
              return { selector, text: this.shortText(text, 60) };
            }
          }
        }
      } catch (e) {
        // 忽略验证码检测异常
      }
      return null;
    },
    detectRiskToast() {
      const seen = new Set();
      let best = null;
      let bestArea = Infinity;
      try {
        for (const selector of this.toastSelectors) {
          let nodes;
          try {
            nodes = document.querySelectorAll(selector);
          } catch (e) {
            continue;
          }
          for (const el of nodes) {
            if (seen.has(el)) continue;
            seen.add(el);
            if (this.isOwnElement(el) || !this.isVisible(el, 30, 14)) continue;
            const text = String(el.innerText || el.textContent || "").trim();
            const normalized = this.normalize(text);
            if (!normalized || normalized.length > 80) continue;
            if (!this.isRiskText(normalized)) continue;
            const rect = el.getBoundingClientRect();
            if (rect.width > 720 || rect.height > 220) continue;
            const area = rect.width * rect.height;
            if (area < bestArea) {
              best = { el, text };
              bestArea = area;
            }
          }
        }
      } catch (e) {
        // 忽略 toast 检测异常
      }
      return best;
    },
    scan() {
      if (!state.isRunning) return false;
      const challenge = this.detectChallenge();
      if (challenge) {
        if (state.riskPause && state.riskPause.requiresManual) return true;
        this.handleChallenge(challenge);
        return true;
      }
      const toast = this.detectRiskToast();
      if (toast && toast.text) {
        this.handleNotice(toast.text, "toast");
        return true;
      }
      return false;
    },
    handleChallenge(detected) {
      if (!state.isRunning) return false;
      if (state.riskPause && state.riskPause.requiresManual) return true;
      const text =
        (detected && detected.text) || "请完成安全验证";
      return this.handleNotice(
        this.classify(text).level === "none" ? "请完成安全验证" : text,
        "challenge"
      );
    },
    handleNotice(text, source = "notice") {
      const info = this.classify(text);
      if (info.level === "none") return false;
      const key = `${info.level}:${this.normalize(text).slice(0, 48)}`;
      const now = Date.now();
      if (state.riskPause && state.riskPause.level === info.level) {
        if (info.level === "daily_limit" && state.isRunning) {
          // 继续走停止流程
        } else {
          return true;
        }
      }
      if (key === this.lastKey && now - this.lastKeyAt < 3500) return true;
      this.lastKey = key;
      this.lastKeyAt = now;

      const short = this.shortText(text);
      const platform = this.platformLabel();
      const active = state.isRunning || !!state.riskPending;

      if (info.level === "daily_limit") {
        state.limitReached = true;
        state.riskPending = "";
        if (state.isRunning) {
          state.riskPause = {
            level: "daily_limit",
            label: info.label,
            reason: short || "今日沟通已达上限",
            requiresManual: false,
            resumeAt: 0,
            startedAt: now,
            token: 0,
            source,
          };
          Core.log(
            `风控提示（${info.label}，${platform}）：「${short}」，已自动停止海投，请明天再试`
          );
          if (typeof stopRunForRiskPause === "function") {
            stopRunForRiskPause("daily_limit");
          }
          NotifyCenter.notify(
            `${platform} 每日上限`,
            "今日沟通/投递已达上限，已自动停止海投，进度已保存",
            { level: "critical", type: "error", tag: "risk-daily-limit", sound: true }
          );
          if (typeof maybeAutoShutdown === "function") {
            maybeAutoShutdown("平台提示今日上限");
          }
        } else {
          Core.log(`检测到 ${platform} 每日上限提示，请明天再试`);
        }
        if (typeof updateRunStatus === "function") updateRunStatus();
        return true;
      }

      if (!active) {
        // 空闲时只记录，不把上一次提示误当作待处理的暂停状态
        Core.log(`检测到 ${platform} ${info.label} 提示：「${short}」`);
        return true;
      }

      if (this.timer) {
        clearTimeout(this.timer);
        this.timer = null;
      }
      const token = ++this.tokenSeq;
      const requiresManual = info.level !== "cooldown";
      state.riskPending = "";
      if (info.level !== "daily_limit") state.limitReached = false;
      state.riskPause = {
        level: info.level,
        label: info.label,
        reason: short,
        requiresManual,
        resumeAt: info.autoResume ? now + this.cooldownMs : 0,
        startedAt: now,
        token,
        source,
      };
      const cooldownMinutes = Math.max(1, Math.round(this.cooldownMs / 60000));
      if (info.level === "cooldown") {
        Core.log(
          `风控提示（${info.label}，${platform}）：「${short}」，已暂停海投并进入冷却，约 ${cooldownMinutes} 分钟后自动继续`
        );
      } else if (info.level === "captcha") {
        Core.log(
          `风控提示（${info.label}，${platform}）：「${short}」，已暂停海投，请人工完成安全验证后点击继续`
        );
      } else {
        Core.log(
          `风控提示（${info.label}，${platform}）：「${short}」，已暂停海投，请人工检查账号状态后点击继续`
        );
      }
      if (typeof stopRunForRiskPause === "function") {
        stopRunForRiskPause(info.level);
      }
      if (info.level === "cooldown") {
        NotifyCenter.notify(
          `${platform} 临时操作频繁`,
          `已暂停并冷却约 ${cooldownMinutes} 分钟，结束后将自动继续`,
          { level: "high", type: "info", tag: "risk-cooldown", sound: true }
        );
        this.timer = setTimeout(() => {
          this.timer = null;
          if (typeof resumeRunFromRiskPause === "function") {
            resumeRunFromRiskPause(token);
          }
        }, this.cooldownMs);
      } else {
        NotifyCenter.notify(
          `${platform} ${info.label}`,
          "已暂停自动操作，请人工完成验证/检查后点击面板中的继续按钮",
          { level: "critical", type: "error", tag: `risk-${info.level}`, sound: true }
        );
      }
      if (typeof updateRunStatus === "function") updateRunStatus();
      return true;
    },
    isPaused() {
      return !!state.riskPause;
    },
    clearPause() {
      if (this.timer) {
        clearTimeout(this.timer);
        this.timer = null;
      }
      state.riskPause = null;
      state.riskPending = "";
    },
  };

  const TakeoverManager = {
    STORAGE_KEY: "manualTakeoverHRs",
    MAX_RECORDS: 200,
    normalizeKey(hrKey) {
      return String(hrKey || "").trim().toLowerCase();
    },
    loadMap() {
      const map = getStoredJSON(this.STORAGE_KEY, {});
      return map && typeof map === "object" && !Array.isArray(map) ? map : {};
    },
    saveMap(map) {
      const keys = Object.keys(map);
      if (keys.length > this.MAX_RECORDS) {
        keys.sort((a, b) =>
          String(map[a]?.updatedAt || map[a]?.at || "").localeCompare(
            String(map[b]?.updatedAt || map[b]?.at || "")
          )
        );
        keys
          .slice(0, keys.length - this.MAX_RECORDS)
          .forEach((key) => delete map[key]);
      }
      try {
        localStorage.setItem(this.STORAGE_KEY, JSON.stringify(map));
      } catch (e) {
        // 忽略存储异常
      }
    },
    get(hrKey) {
      const key = this.normalizeKey(hrKey);
      if (!key) return null;
      return this.loadMap()[key] || null;
    },
    isTakenOver(hrKey) {
      return !!this.get(hrKey);
    },
    list() {
      return Object.values(this.loadMap()).sort((a, b) =>
        String(b.updatedAt || b.at || "").localeCompare(
          String(a.updatedAt || a.at || "")
        )
      );
    },
    count() {
      return this.list().length;
    },
    setTakeover(hrKey, info = {}) {
      const key = this.normalizeKey(hrKey);
      if (!key) return null;
      const map = this.loadMap();
      const now = new Date().toISOString();
      const existing = map[key] || {};
      map[key] = {
        ...existing,
        hrKey: hrKey || key,
        hrName: info.hrName || existing.hrName || "",
        company: info.company || existing.company || "",
        jobTitle: info.jobTitle || existing.jobTitle || "",
        reason: info.reason || existing.reason || "人工接管",
        message: info.message || existing.message || "",
        source: info.source || existing.source || "manual",
        at: existing.at || now,
        updatedAt: now,
      };
      this.saveMap(map);
      return map[key];
    },
    noteKeyMessage(hrKey, info = {}) {
      const key = this.normalizeKey(hrKey);
      if (!key) return null;
      const record = this.setTakeover(key, info);
      if (!record) return null;
      const map = this.loadMap();
      if (map[key]) {
        map[key].lastAlert = {
          label: info.reason || "关键消息",
          message: String(info.message || "").slice(0, 200),
          at: new Date().toISOString(),
        };
        map[key].updatedAt = new Date().toISOString();
        this.saveMap(map);
        return map[key];
      }
      return record;
    },
    release(hrKey) {
      const key = this.normalizeKey(hrKey);
      if (!key) return false;
      const map = this.loadMap();
      if (!map[key]) return false;
      delete map[key];
      this.saveMap(map);
      return true;
    },
    clearAll() {
      try {
        localStorage.removeItem(this.STORAGE_KEY);
      } catch (e) {
        // 忽略存储异常
      }
    },
  };

  const KeyMessageDetector = {
    detect(text) {
      const raw = String(text || "").replace(/\s+/g, "");
      if (!raw) return null;
      if (
        /(?:无法|不能|暂不|不方便|不).{0,4}(?:安排|进行|参加).{0,4}面试|面试.{0,4}(?:不通过|未通过|取消)|不太合适|不合适|暂不考虑|已招满|岗位已关闭/.test(
          raw
        )
      ) {
        return null;
      }
      if (
        /面试|复试|初试|终面|笔试|视频面|电话面|现场面|约个时间|约时间|什么时候方便|到岗|入职时间|录用通知|发offer/i.test(
          raw
        )
      ) {
        return { type: "interview", label: "面试/到岗邀约", priority: "high" };
      }
      if (
        /(?:加|交换|方便给|发我|提供).{0,6}(?:微信|vx|v信|联系方式|电话|手机号)|(?:微信|手机号|电话).{0,6}(?:多少|发我|联系)|offer|录用|薪资|期望薪|谈薪|待遇|简历通过|初筛通过|面试通过/i.test(
          raw
        )
      ) {
        return { type: "contact", label: "联系方式/录用意向", priority: "high" };
      }
      return null;
    },
  };

  const TaskQueue = {
    STORAGE_KEY: "haitouQueueStateV1",
    MAX_HANDLED: 900,
    state: null,
    _loaded: false,
    emptyStats() {
      return { scanned: 0, matched: 0, success: 0, skipped: 0, failed: 0 };
    },
    syncFromStorage() {
      if (this._loaded) return this.state;
      const saved = getStoredJSON(this.STORAGE_KEY, null);
      this.state =
        saved && saved.version === 1 && Array.isArray(saved.tasks)
          ? saved
          : null;
      this._loaded = true;
      return this.state;
    },
    reload() {
      this._loaded = false;
      return this.syncFromStorage();
    },
    persist() {
      if (this.state) {
        this.state.updatedAt = Date.now();
        try {
          localStorage.setItem(this.STORAGE_KEY, JSON.stringify(this.state));
        } catch (e) {
          // 忽略存储异常
        }
      }
      this._loaded = true;
      if (typeof renderQueuePanel === "function") renderQueuePanel();
      if (typeof updateRunControlButton === "function") {
        updateRunControlButton();
      }
      if (typeof updateRunStatus === "function") updateRunStatus();
    },
    computeSignature() {
      return JSON.stringify({
        include: state.includeKeywords || [],
        exclude: state.excludeKeywords || [],
        detailExclude: state.detailExcludeKeywords || [],
        companyInclude: state.companyIncludeKeywords || [],
        companyExclude: state.companyExcludeKeywords || [],
        tagInclude: state.tagIncludeKeywords || [],
        tagExclude: state.tagExcludeKeywords || [],
        location: state.locationKeywords || [],
        locationOrder: !!state.locationOrderEnabled,
        salaryMin: state.salaryMin ?? null,
        salaryMax: state.salaryMax ?? null,
        officialExperience: settings.officialExperience || "不限",
        officialEducation: settings.officialEducation || "不限",
        excludeHeadhunters: !!settings.excludeHeadhunters,
      });
    },
    useCityQueue() {
      return !!(
        state.locationOrderEnabled &&
        Array.isArray(state.locationKeywords) &&
        state.locationKeywords.length > 0
      );
    },
    createTask(name, city) {
      const now = Date.now();
      return {
        id: `${city ? "city" : "page"}:${name}:${now.toString(36)}:${Math.random()
          .toString(36)
          .slice(2, 6)}`,
        name: name || "全部地区",
        city: city || "",
        status: "pending",
        handled: {},
        counts: { success: 0, skipped: 0, failed: 0 },
        createdAt: now,
        updatedAt: now,
      };
    },
    buildTasks() {
      if (this.useCityQueue()) {
        return state.locationKeywords.map((keyword) =>
          this.createTask(keyword, keyword)
        );
      }
      const locations = state.locationKeywords || [];
      const name =
        locations.length === 1
          ? locations[0]
          : locations.length > 1
          ? "当前页面（原顺序）"
          : "全部地区";
      return [this.createTask(name, "")];
    },
    normalizeLoaded(saved) {
      if (!saved) return null;
      saved.tasks = saved.tasks.filter(
        (task) => task && typeof task === "object"
      );
      saved.tasks.forEach((task) => {
        if (!task.handled || typeof task.handled !== "object") task.handled = {};
        if (!task.counts || typeof task.counts !== "object") {
          task.counts = { success: 0, skipped: 0, failed: 0 };
        }
        ["success", "skipped", "failed"].forEach((key) => {
          const value = Number(task.counts[key]);
          task.counts[key] = Number.isFinite(value) && value > 0 ? value : 0;
        });
        if (!["pending", "active", "done"].includes(task.status)) {
          task.status = "pending";
        }
        task.name = String(task.name || "全部地区");
        task.city = String(task.city || "");
      });
      saved.stats = Object.assign(this.emptyStats(), saved.stats || {});
      saved.waitingCity = String(saved.waitingCity || "");
      return saved;
    },
    prepare({ resumeEnabled = true } = {}) {
      const saved = this.normalizeLoaded(this.reload());
      const signature = this.computeSignature();
      const resumable =
        !!saved &&
        saved.signature === signature &&
        !saved.completed &&
        saved.tasks.some((task) => ["active", "pending"].includes(task.status));
      if (resumeEnabled && resumable) {
        this.state = saved;
        let active = this.state.tasks.find((task) => task.status === "active");
        if (!active) {
          active = this.state.tasks.find((task) => task.status === "pending");
          if (active) active.status = "active";
        }
        this.state.activeTaskId = active ? active.id : "";
        if (!active) {
          this.state.completed = true;
          this.state.waitingCity = "";
          state.queueActiveCity = "";
          state.queueWaitingCity = "";
        } else {
          state.queueActiveCity = active.city || "";
          state.queueWaitingCity = this.state.waitingCity || "";
        }
        this.persist();
        return {
          resumed: true,
          task: active || null,
          waitingCity: this.state.waitingCity || "",
          snapshot: this.state,
        };
      }
      const tasks = this.buildTasks();
      if (tasks.length) tasks[0].status = "active";
      this.state = {
        version: 1,
        signature,
        useQueue: this.useCityQueue(),
        day: getToday(),
        tasks,
        activeTaskId: tasks[0] ? tasks[0].id : "",
        waitingCity: "",
        completed: false,
        stats: this.emptyStats(),
        startedAt: Date.now(),
        updatedAt: Date.now(),
      };
      state.queueActiveCity = tasks[0]?.city || "";
      state.queueWaitingCity = "";
      this.persist();
      return {
        resumed: false,
        task: tasks[0] || null,
        waitingCity: "",
        snapshot: this.state,
      };
    },
    getTasks() {
      const saved = this.syncFromStorage();
      return saved ? saved.tasks : [];
    },
    getActiveTask() {
      const saved = this.syncFromStorage();
      if (!saved) return null;
      return (
        saved.tasks.find((task) => task.id === saved.activeTaskId) ||
        saved.tasks.find((task) => task.status === "active") ||
        null
      );
    },
    getWaitingCity() {
      const saved = this.syncFromStorage();
      return saved && !saved.completed ? saved.waitingCity || "" : "";
    },
    isCompleted() {
      const saved = this.syncFromStorage();
      return !!(saved && saved.completed);
    },
    canResume() {
      const saved = this.syncFromStorage();
      return !!(
        saved &&
        !saved.completed &&
        saved.tasks.some((task) => ["active", "pending"].includes(task.status))
      );
    },
    isManaged() {
      return !!(this.state && !this.state.completed);
    },
    usesCityQueue() {
      return !!(this.state && this.state.useQueue);
    },
    isMultiCity() {
      return !!(
        this.state &&
        this.state.useQueue &&
        this.state.tasks &&
        this.state.tasks.length > 1
      );
    },
    fingerprint({ jobId = "", title = "", company = "", location = "", salary = "" } = {}) {
      const id = String(jobId || "").trim();
      if (id) return `id:${id.slice(0, 80)}`;
      const source = [title, company, location, salary]
        .map((part) =>
          String(part || "")
            .toLowerCase()
            .replace(/\s+/g, "")
        )
        .join("|");
      let hash = 5381;
      for (let i = 0; i < source.length; i++) {
        hash = ((hash << 5) + hash + source.charCodeAt(i)) >>> 0;
      }
      const titlePart = String(title || "")
        .toLowerCase()
        .replace(/\s+/g, "")
        .slice(0, 14);
      return `h${hash.toString(36)}:${titlePart}`;
    },
    pruneHandled(task) {
      const keys = Object.keys(task.handled);
      if (keys.length <= this.MAX_HANDLED) return;
      keys.sort(
        (a, b) =>
          Number(task.handled[a]?.t || 0) - Number(task.handled[b]?.t || 0)
      );
      keys
        .slice(0, keys.length - this.MAX_HANDLED)
        .forEach((key) => delete task.handled[key]);
    },
    markHandled(key, status) {
      if (!key || !this.state || this.state.completed) return false;
      const task = this.getActiveTask();
      if (!task) return false;
      if (task.handled[key]) return false;
      const code = status === "success" ? "s" : status === "failed" ? "f" : "k";
      task.handled[key] = { s: code, t: Date.now() };
      task.counts[status] = (task.counts[status] || 0) + 1;
      task.updatedAt = Date.now();
      this.pruneHandled(task);
      this.syncStats();
      return true;
    },
    isHandled(key, taskId = "") {
      if (!key || !this.state) return false;
      const task = taskId
        ? this.getTasks().find((item) => item.id === taskId)
        : this.getActiveTask();
      const record = task && task.handled ? task.handled[key] : null;
      return !!record && record.s !== "f";
    },
    syncStats() {
      if (!this.state) return;
      this.state.stats = Object.assign(this.emptyStats(), state.stats || {});
      this.state.day = this.state.day || getToday();
      this.persist();
    },
    setWaitingCity(city) {
      if (!this.state) return;
      this.state.waitingCity = String(city || "");
      state.queueWaitingCity = this.state.waitingCity;
      this.syncStats();
    },
    clearWaiting() {
      if (!this.state) return "";
      const previous = this.state.waitingCity || "";
      if (previous) {
        this.state.waitingCity = "";
        state.queueWaitingCity = "";
        this.syncStats();
      }
      return previous;
    },
    completeActiveTask() {
      if (!this.state) {
        return { done: true, finished: null, next: null, waitingCity: "" };
      }
      const current = this.getActiveTask();
      if (current) {
        current.status = "done";
        current.updatedAt = Date.now();
      }
      const next = this.state.tasks.find((task) => task.status === "pending");
      if (!next) {
        this.state.activeTaskId = "";
        this.state.waitingCity = "";
        this.state.completed = true;
        this.state.completedAt = Date.now();
        state.queueActiveCity = "";
        state.queueWaitingCity = "";
        this.syncStats();
        return { done: true, finished: current, next: null, waitingCity: "" };
      }
      next.status = "active";
      next.updatedAt = Date.now();
      this.state.activeTaskId = next.id;
      this.state.waitingCity = this.state.useQueue ? next.city || "" : "";
      state.queueActiveCity = next.city || "";
      state.queueWaitingCity = this.state.waitingCity;
      this.syncStats();
      return {
        done: false,
        finished: current,
        next,
        waitingCity: this.state.waitingCity,
      };
    },
    getSummary() {
      const saved = this.syncFromStorage();
      const stats = Object.assign(this.emptyStats(), saved?.stats || {});
      const tasks = saved?.tasks || [];
      return {
        ...stats,
        totalTasks: tasks.length,
        doneTasks: tasks.filter((task) => task.status === "done").length,
        activeTask:
          tasks.find((task) => task.id === saved?.activeTaskId) ||
          tasks.find((task) => task.status === "active") ||
          null,
        isMultiCity: !!(saved && saved.useQueue && tasks.length > 1),
        completed: !!(saved && saved.completed),
      };
    },
    reset() {
      try {
        localStorage.removeItem(this.STORAGE_KEY);
      } catch (e) {
        // 忽略存储异常
      }
      this.state = null;
      this._loaded = true;
      state.queueActiveCity = "";
      state.queueWaitingCity = "";
      if (typeof renderQueuePanel === "function") renderQueuePanel();
      if (typeof updateRunControlButton === "function") {
        updateRunControlButton();
      }
      if (typeof updateRunStatus === "function") updateRunStatus();
    },
  };

  const JobRanking = {
    getResumeKeywords() {
      try {
        const resume =
          typeof ResumeManager !== "undefined"
            ? ResumeManager.getActiveResume()
            : null;
        const profile = resume?.profile || {};
        const list = [];
        (Array.isArray(profile.targetPositions)
          ? profile.targetPositions
          : []
        ).forEach((item) => list.push(String(item || "").trim().toLowerCase()));
        (Array.isArray(profile.skills) ? profile.skills : []).forEach((item) =>
          list.push(String(item || "").trim().toLowerCase())
        );
        return Array.from(new Set(list.filter((item) => item.length >= 2))).slice(
          0,
          30
        );
      } catch (e) {
        return [];
      }
    },
    isOnline(meta = {}) {
      if (meta.online === true || meta.bossOnline === true) return true;
      const text = String(meta.activeText || meta.activeTime || "");
      return text.includes("在线") && !text.includes("不在线");
    },
    computeScore(meta = {}) {
      const title = String(meta.title || "").toLowerCase();
      const company = String(meta.company || "").toLowerCase();
      const tags = (Array.isArray(meta.tags) ? meta.tags : [])
        .map((tag) => String(tag || "").toLowerCase())
        .join(" ");
      const haystack = `${title} ${tags} ${company}`;
      const reasons = [];
      let score = 35;

      const include = Array.isArray(state.includeKeywords)
        ? state.includeKeywords
        : [];
      if (include.length) {
        const titleHits = include.filter((keyword) =>
          title.includes(keyword)
        ).length;
        const tagHits = include.filter(
          (keyword) => !title.includes(keyword) && tags.includes(keyword)
        ).length;
        if (titleHits) {
          score += Math.min(32, titleHits * 16);
          reasons.push(`职位名命中 ${titleHits} 个包含词`);
        }
        if (tagHits) {
          score += Math.min(14, tagHits * 7);
          reasons.push(`标签命中 ${tagHits} 个包含词`);
        }
      } else {
        score += 8;
      }

      const resumeKeywords = this.getResumeKeywords();
      const matchedResumeKeys = [];
      resumeKeywords.forEach((keyword) => {
        if (haystack.includes(keyword) && !matchedResumeKeys.includes(keyword)) {
          matchedResumeKeys.push(keyword);
        }
      });
      if (matchedResumeKeys.length) {
        score += Math.min(26, matchedResumeKeys.length * 7);
        reasons.push(
          `简历技能/意向匹配：${matchedResumeKeys.slice(0, 3).join("、")}`
        );
      }

      const tagList = Array.isArray(meta.tags) ? meta.tags.map(String) : [];
      const positivePattern =
        /双休|五险一金|六险一金|年终奖|周末双休|不加班|弹性工作|免费三餐|餐补|房补|股票期权|定期体检|带薪年假|补充医疗/;
      const negativePattern = /单休|大小周|996|无偿加班|长期出差|外包/;
      const positiveCount = tagList.filter((tag) => positivePattern.test(tag)).length;
      if (positiveCount) {
        score += Math.min(8, positiveCount * 4);
        reasons.push("福利标签较好");
      }
      if (tagList.some((tag) => negativePattern.test(tag))) {
        score -= 10;
        reasons.push("含单休/加班等标签");
      }

      const activeText = String(meta.activeText || meta.activeTime || "");
      if (this.isOnline(meta)) {
        score += 12;
        reasons.push("HR 在线");
      } else {
        const level =
          typeof getRecruiterStatusLevel === "function"
            ? getRecruiterStatusLevel(activeText)
            : -1;
        if (level === 1) score += 8;
        else if (level === 2) score += 5;
        else if (level === 3) score += 2;
        if (level >= 1 && level <= 3) {
          reasons.push(`HR ${activeText.trim()}`);
        }
      }

      try {
        const parsed =
          typeof parseSalaryText === "function"
            ? parseSalaryText(meta.salary || "")
            : null;
        if (parsed) {
          const mid = (parsed.min + parsed.max) / 2;
          if (mid >= 15) score += 4;
        }
      } catch (e) {
        // 忽略薪资解析异常
      }

      score = Math.max(0, Math.min(100, Math.round(score)));
      return { score, reasons };
    },
    summarize(jobList = []) {
      let online = 0;
      let topScore = 0;
      jobList.forEach((card) => {
        if (this.isCardOnline(card)) online++;
        const score = Number(card?.__haitouMatchScore?.score) || 0;
        if (score > topScore) topScore = score;
      });
      return { online, topScore };
    },
    isCardOnline(card) {
      if (!card) return false;
      if (card.__haitouOnline === true) return true;
      const apiInfo = card.__bossApiInfo || card.__zlMeta || null;
      if (!apiInfo) return false;
      return this.isOnline({
        online: apiInfo.online === true || apiInfo.bossOnline === true,
        bossOnline: apiInfo.bossOnline === true,
        activeText: apiInfo.activeText || apiInfo.activeTime || "",
      });
    },
  };

  // ==================== 多日未读 / 未回复自动跟进 ====================
  const FollowUpManager = {
    defaultMessage: "您好，之前给您发的消息不知道您是否看到～我对这个岗位依然很感兴趣，期待您的回复，谢谢！",
    getConfig() {
      const daysRaw = parseInt(settings.followUpDays, 10);
      const maxRaw = parseInt(settings.followUpMaxPerDay, 10);
      return {
        enabled: isVipActive() && settings.autoFollowUpEnabled !== false,
        days: Number.isFinite(daysRaw) && daysRaw >= 1 ? Math.min(30, daysRaw) : 3,
        message: String(settings.followUpMessage || "").trim() || this.defaultMessage,
        maxPerDay: Number.isFinite(maxRaw) && maxRaw >= 0 ? Math.min(200, maxRaw) : 20,
      };
    },
    getAppliedTime(record) {
      const t = Date.parse((record && (record.appliedAt || record.createdAt)) || "");
      return Number.isFinite(t) ? t : 0;
    },
    getDueRecords(now = Date.now()) {
      const cfg = this.getConfig();
      if (!cfg.enabled) return [];
      const cutoff = now - cfg.days * 86400000;
      return ApplicationStore.loadRecords()
        .filter((r) => {
          if (!r || r.status !== "applied") return false;
          if (Number(r.replyCount || 0) > 0 || r.replyAt || r.inviteInterview) return false;
          if (Number(r.followUpCount || 0) >= 1 || r.followUpAt) return false;
          const applied = this.getAppliedTime(r);
          return applied > 0 && applied <= cutoff;
        })
        .sort((a, b) => this.getAppliedTime(a) - this.getAppliedTime(b));
    },
    getTodayCount(now = Date.now()) {
      const start = new Date(now);
      start.setHours(0, 0, 0, 0);
      const from = start.getTime();
      return ApplicationStore.loadRecords().filter((r) => {
        if (!r || !r.followUpAt) return false;
        const t = Date.parse(r.followUpAt);
        return Number.isFinite(t) && t >= from;
      }).length;
    },
    findDueRecordForChat(meta = {}) {
      const due = this.getDueRecords();
      if (!due.length) return null;
      const companyKey = ApplicationStore.normalizeCompany(meta.company || "");
      const titleKey = ApplicationStore.normalizeTitle(meta.jobTitle || "");
      const hrName = String(meta.hrName || "").trim();
      if (companyKey) {
        const byCompany = due.find((r) => r.companyKey === companyKey);
        if (byCompany) return byCompany;
      }
      if (titleKey) {
        const byTitle = due.find((r) => ApplicationStore.normalizeTitle(r.title) === titleKey);
        if (byTitle) return byTitle;
      }
      if (hrName) {
        const byHr = due.find((r) => r.hrName && r.hrName === hrName);
        if (byHr) return byHr;
      }
      if (due.length === 1 && !companyKey && !titleKey) return due[0];
      return null;
    },
    markFollowUp(record, message) {
      if (!record || !record.id) return false;
      const records = ApplicationStore.loadRecords();
      const target = records.find((r) => r.id === record.id);
      if (!target) return false;
      const now = new Date().toISOString();
      target.followUpAt = now;
      target.followUpCount = Number(target.followUpCount || 0) + 1;
      target.followUpMessage = String(message || "");
      target.updatedAt = now;
      ApplicationStore.saveRecords(records);
      return true;
    },
    formatDueSummary() {
      const cfg = this.getConfig();
      const due = this.getDueRecords();
      if (!cfg.enabled) return "";
      if (!due.length) return `自动跟进：已开启（投递满 ${cfg.days} 天无回复时跟进，当前无待跟进）`;
      return `自动跟进：已开启（投递满 ${cfg.days} 天无回复时跟进，当前待跟进 ${due.length} 个，打开对应聊天会话后自动发送）`;
    },
  };

  const BOSSModalGuard = {
    started: false,
    isHandling: false,
    tickScheduled: false,
    lastCheckAt: 0,
    lastLogAt: 0,
    limitNotifiedAt: 0,
    observer: null,
    timer: null,

    ownSelectors:
      "#boss-pro-panel, #boss-mini-icon, #boss-settings-dialog, #boss-activation-dialog, #boss-modal-backdrop, #letter-overlay, #guide-tooltip, #guide-overlay, .bhp-modal, .bhp-welcome-overlay, .bhp-toast-stack, .bhp-mini-icon, .bhp-panel",

    normalize(text) {
      return String(text || "").replace(/\s+/g, "");
    },

    isOwnElement(el) {
      if (!el || !el.closest) return false;
      try {
        return !!el.closest(this.ownSelectors);
      } catch (e) {
        return false;
      }
    },

    isVisible(el, minWidth = 24, minHeight = 16) {
      if (!el || !el.isConnected || !el.getBoundingClientRect) return false;
      try {
        const style = window.getComputedStyle(el);
        if (
          style.display === "none" ||
          style.visibility === "hidden" ||
          style.visibility === "collapse" ||
          parseFloat(style.opacity) === 0
        ) {
          return false;
        }
        const rect = el.getBoundingClientRect();
        if (rect.width < minWidth || rect.height < minHeight) return false;
        return (
          rect.bottom > 0 &&
          rect.right > 0 &&
          rect.top < window.innerHeight &&
          rect.left < window.innerWidth
        );
      } catch (e) {
        return false;
      }
    },

    isLimitText(text) {
      const t = this.normalize(text);
      if (!t) return false;
      return RiskControl.isRiskText(t);
    },

    isMilestoneText(text) {
      const t = this.normalize(text);
      if (!t) return false;
      // 沟通进度提示（如「你已经和 120 个 BOSS 沟通了」/ 智联同类进度提示）：只关闭弹窗并继续
      return /(?:和|与)\d+(?:个|位|名|次)?(?:boss|老板|hr|招聘者)[^。！？!?]{0,16}(?:沟通|聊|打招呼)|(?:沟通|聊过|打招呼)[^。！？!?]{0,12}\d+(?:个|位|名|次)?(?:boss|老板|hr|招聘者)|(?:今日|今天)已?(?:沟通|打招呼)\d+(?:个|位|名|次)/i.test(
        t
      );
    },

    findStayButton() {
      const selector =
        'a, button, [role="button"], .default-btn, .cancel-btn, .sure-btn, [class*="btn"], [class*="Btn"]';
      const stayTexts = new Set([
        "留在此页",
        "留在主页",
        "留在当前页",
        "留在本页",
        "留在该页",
      ]);

      let nodes;
      try {
        nodes = document.querySelectorAll(selector);
      } catch (e) {
        nodes = [];
      }

      for (const el of nodes) {
        if (this.isOwnElement(el) || !this.isVisible(el)) continue;
        const text = this.normalize(el.innerText || el.textContent || "");
        if (stayTexts.has(text)) return el;
      }

      try {
        const all = document.querySelectorAll("span, div, p, a, button");
        for (const el of all) {
          if (this.isOwnElement(el) || !this.isVisible(el)) continue;
          const text = this.normalize(el.innerText || el.textContent || "");
          if (stayTexts.has(text)) return el;
        }
      } catch (e) {
        // 忽略
      }
      return null;
    },

    findDialogElementByText(predicate) {
      const selectors = [
        ".greet-boss-container",
        ".dialog-con",
        ".dialog-container",
        ".dialog-wrap",
        ".boss-dialog",
        '[role="dialog"]',
        '[role="alertdialog"]',
        '[class*="dialog"]',
        '[class*="Dialog"]',
        '[class*="modal"]',
        '[class*="Modal"]',
        '[class*="popup"]',
        '[class*="Popup"]',
      ];
      const seen = new Set();
      let best = null;
      let bestArea = Infinity;

      for (const selector of selectors) {
        let nodes;
        try {
          nodes = document.querySelectorAll(selector);
        } catch (e) {
          continue;
        }
        for (const el of nodes) {
          if (seen.has(el)) continue;
          seen.add(el);
          if (this.isOwnElement(el) || !this.isVisible(el)) continue;

          const text = el.innerText || el.textContent || "";
          if (typeof predicate !== "function" || !predicate(text)) continue;

          const rect = el.getBoundingClientRect();
          const area = rect.width * rect.height;
          if (rect.width >= 80 && rect.height >= 30 && area < bestArea) {
            best = el;
            bestArea = area;
          }
        }
      }
      return best;
    },

    findLimitDialogElement() {
      const selectors = [
        ".greet-boss-container",
        ".dialog-con",
        ".dialog-container",
        ".dialog-wrap",
        ".boss-dialog",
        '[role="dialog"]',
        '[role="alertdialog"]',
        '[class*="dialog"]',
        '[class*="Dialog"]',
        '[class*="modal"]',
        '[class*="Modal"]',
        '[class*="popup"]',
        '[class*="Popup"]',
      ];
      const seen = new Set();
      let best = null;
      let bestArea = Infinity;

      for (const selector of selectors) {
        let nodes;
        try {
          nodes = document.querySelectorAll(selector);
        } catch (e) {
          continue;
        }
        for (const el of nodes) {
          if (seen.has(el)) continue;
          seen.add(el);
          if (this.isOwnElement(el) || !this.isVisible(el)) continue;

          const text = el.innerText || el.textContent || "";
          if (!this.isLimitText(text)) continue;

          const rect = el.getBoundingClientRect();
          const area = rect.width * rect.height;
          if (rect.width >= 80 && rect.height >= 30 && area < bestArea) {
            best = el;
            bestArea = area;
          }
        }
      }
      return best;
    },

    findLimitToastElement() {
      const selectors = [
        '[class*="toast"]',
        '[class*="Toast"]',
        '[class*="tip"]',
        '[class*="Tip"]',
        '[class*="message"]',
        '[class*="Message"]',
        '[class*="msg"]',
        '[class*="Msg"]',
        '[class*="notice"]',
        '[class*="Notice"]',
        '[class*="alert"]',
        '[class*="Alert"]',
        '[class*="warn"]',
        '[class*="Warn"]',
        '[role="alert"]',
        '[role="status"]',
        '[id*="toast"]',
        '[id*="tip"]',
        '[id*="message"]',
      ];
      const seen = new Set();
      let best = null;
      let bestArea = Infinity;
      for (const selector of selectors) {
        let nodes;
        try {
          nodes = document.querySelectorAll(selector);
        } catch (e) {
          continue;
        }
        for (const el of nodes) {
          if (seen.has(el)) continue;
          seen.add(el);
          if (this.isOwnElement(el) || !this.isVisible(el, 30, 14)) continue;
          const text = el.innerText || el.textContent || "";
          if (!this.isLimitText(text)) continue;
          const normalized = this.normalize(text);
          if (!normalized || normalized.length > 80) continue;
          const rect = el.getBoundingClientRect();
          if (rect.width > 720 || rect.height > 220) continue;
          const area = rect.width * rect.height;
          if (area < bestArea) {
            best = el;
            bestArea = area;
          }
        }
      }
      return best;
    },

    findCloseButton(root) {
      if (!root) return null;
      const selectors = [
        '[class*="close"]',
        '[class*="Close"]',
        '[class*="guanbi"]',
        ".icon-close",
        ".el-dialog__headerbtn",
        ".ant-modal-close",
        '[aria-label="关闭"]',
        '[aria-label="Close"]',
        '[title="关闭"]',
        '[title="Close"]',
        "button.close",
        "a.close",
        "i.close",
        "span.close",
      ];
      const seen = new Set();
      const candidates = [];

      for (const selector of selectors) {
        let nodes;
        try {
          nodes = root.querySelectorAll(selector);
        } catch (e) {
          continue;
        }
        for (const el of nodes) {
          if (seen.has(el)) continue;
          seen.add(el);
          if (this.isOwnElement(el) || !this.isVisible(el, 6, 6)) continue;

          const rect = el.getBoundingClientRect();
          if (rect.width > 140 || rect.height > 140) continue;

          const text = this.normalize(el.innerText || el.textContent || "");
          if (text.length > 4) continue;
          if (text.includes("继续") || text.includes("留在此页")) continue;

          let insideActionBtn = false;
          try {
            const btnAncestor = el.closest("button, a, [role='button']");
            if (btnAncestor) {
              const btnText = this.normalize(
                btnAncestor.innerText || btnAncestor.textContent || ""
              );
              if (
                btnText.includes("继续沟通") ||
                btnText.includes("留在此页")
              ) {
                insideActionBtn = true;
              }
            }
          } catch (e) {
            // 忽略
          }
          if (insideActionBtn) continue;

          const cls = typeof el.className === "string" ? el.className : "";
          let score = rect.width * rect.height;
          if (/close|guanbi/i.test(cls)) score -= 1000000;
          if (el.tagName === "BUTTON" || el.tagName === "A") score -= 200000;
          candidates.push({ el, score });
        }
      }

      candidates.sort((a, b) => a.score - b.score);
      return candidates.length ? candidates[0].el : null;
    },

    findConfirmButton(root) {
      if (!root) return null;
      const confirmTexts = new Set([
        "好",
        "好的",
        "好吧",
        "知道了",
        "我知道了",
        "明白",
        "明白了",
        "确定",
        "确认",
        "OK",
        "Ok",
        "ok",
      ]);
      const nodes = [];
      try {
        nodes.push(
          ...root.querySelectorAll(
            'button, a, [role="button"], .sure-btn, .default-btn, .confirm-btn, [class*="btn"], [class*="Btn"]'
          )
        );
      } catch (e) {
        // 忽略
      }
      // 兜底：部分弹窗按钮由 span / div 绑定点击事件
      try {
        nodes.push(...root.querySelectorAll("span, div, p"));
      } catch (e) {
        // 忽略
      }

      const seenNodes = new Set();
      const seenTargets = new Set();
      const candidates = [];
      for (const el of nodes) {
        if (seenNodes.has(el)) continue;
        seenNodes.add(el);
        if (this.isOwnElement(el) || !this.isVisible(el, 6, 6)) continue;
        const text = this.normalize(
          el.innerText || el.textContent || el.getAttribute("value") || ""
        );
        if (!confirmTexts.has(text)) continue;

        let target = el;
        try {
          target =
            (el.closest &&
              el.closest(
                'button, a, [role="button"], .sure-btn, .default-btn, .confirm-btn, [class*="btn"], [class*="Btn"]'
              )) ||
            el;
        } catch (e) {
          target = el;
        }
        if (seenTargets.has(target)) continue;
        seenTargets.add(target);
        if (this.isOwnElement(target) || !this.isVisible(target, 6, 6)) {
          continue;
        }

        const rect = target.getBoundingClientRect();
        if (rect.width > 360 || rect.height > 140) continue;
        const cls =
          typeof target.className === "string" ? target.className : "";
        let score = rect.width * rect.height;
        if (target.tagName === "BUTTON" || target.tagName === "A") {
          score -= 200000;
        }
        if (/sure|confirm|default|primary|ok/i.test(cls)) score -= 100000;
        candidates.push({ el: target, score });
      }
      candidates.sort((a, b) => a.score - b.score);
      return candidates.length ? candidates[0].el : null;
    },

    findDialogRoot(anchor) {
      if (!anchor) return null;
      let best = null;
      let current = anchor;

      for (
        let depth = 0;
        depth < 14 &&
        current &&
        current !== document.body &&
        current !== document.documentElement;
        depth++, current = current.parentElement
      ) {
        if (this.isOwnElement(current)) break;

        const cls =
          typeof current.className === "string" ? current.className : "";
        const role = current.getAttribute
          ? current.getAttribute("role") || ""
          : "";
        const isDialogLike =
          /dialog|modal|popup|greet|alert|confirm/i.test(cls) ||
          role === "dialog" ||
          role === "alertdialog";
        const text = this.normalize(
          current.innerText || current.textContent || ""
        );
        const hasClose = this.findCloseButton(current) !== null;

        if (
          isDialogLike &&
          (text.includes("继续沟通") ||
            text.includes("留在此页") ||
            this.isLimitText(text) ||
            hasClose)
        ) {
          // 继续向上查找，尽量拿到最外层弹窗容器（例如 dialog-wrap 包住 dialog-container）
          best = current;
        }
      }

      if (best) return best;

      current = anchor;
      for (
        let depth = 0;
        depth < 8 && current && current !== document.body;
        depth++, current = current.parentElement
      ) {
        if (this.isOwnElement(current)) break;
        const text = this.normalize(
          current.innerText || current.textContent || ""
        );
        if (text.includes("继续沟通") || this.isLimitText(text)) {
          const rect = current.getBoundingClientRect();
          if (rect.width < window.innerWidth * 0.98) return current;
        }
      }

      return anchor.parentElement || anchor;
    },

    safeClick(el) {
      if (!el) return false;
      let target = el;
      try {
        target =
          (el.closest && el.closest('button, a, [role="button"]')) || el;
      } catch (e) {
        target = el;
      }

      try {
        if (typeof target.click === "function") {
          target.click();
          return true;
        }
        target.dispatchEvent(
          new MouseEvent("click", {
            bubbles: true,
            cancelable: true,
            view: window,
          })
        );
        return true;
      } catch (e) {
        try {
          target.dispatchEvent(
            new MouseEvent("click", {
              bubbles: true,
              cancelable: true,
              view: window,
            })
          );
          return true;
        } catch (e2) {
          return false;
        }
      }
    },

    pressEscape() {
      const init = {
        key: "Escape",
        code: "Escape",
        keyCode: 27,
        which: 27,
        bubbles: true,
        cancelable: true,
      };
      try {
        if (document.activeElement) {
          document.activeElement.dispatchEvent(
            new KeyboardEvent("keydown", init)
          );
        }
      } catch (e) {
        // 忽略
      }
      try {
        document.dispatchEvent(new KeyboardEvent("keydown", init));
      } catch (e) {
        // 忽略
      }
      try {
        window.dispatchEvent(new KeyboardEvent("keydown", init));
      } catch (e) {
        // 忽略
      }
    },

    forceHideDialog(dialog) {
      if (!dialog) return;
      let root = dialog;
      let current = dialog;

      for (
        let depth = 0;
        depth < 6 &&
        current &&
        current.parentElement &&
        current.parentElement !== document.body;
        depth++
      ) {
        const parent = current.parentElement;
        let style;
        try {
          style = window.getComputedStyle(parent);
        } catch (e) {
          break;
        }
        const rect = parent.getBoundingClientRect();
        const coversMost =
          rect.width >= window.innerWidth * 0.7 &&
          rect.height >= window.innerHeight * 0.5;
        const cls =
          typeof parent.className === "string" ? parent.className : "";
        const overlayLike =
          coversMost &&
          (style.position === "fixed" ||
            style.position === "absolute" ||
            /dialog|modal|popup|mask|overlay|wrap/i.test(cls));

        if (!overlayLike) break;
        root = parent;
        current = parent;
      }

      try {
        root.style.setProperty("display", "none", "important");
        root.setAttribute("data-bhp-closed", "1");
      } catch (e) {
        // 忽略
      }

      // 同时隐藏残留的全屏空白遮罩
      try {
        const overlays = document.querySelectorAll(
          '[class*="mask"], [class*="overlay"], [class*="backdrop"], .v-modal'
        );
        overlays.forEach((overlay) => {
          if (overlay === root || overlay.contains(root)) return;
          if (this.isOwnElement(overlay) || !this.isVisible(overlay)) return;
          const rect = overlay.getBoundingClientRect();
          if (
            rect.width < window.innerWidth * 0.7 ||
            rect.height < window.innerHeight * 0.5
          ) {
            return;
          }
          const text = this.normalize(overlay.innerText || "");
          if (text.length > 0) return;
          overlay.style.setProperty("display", "none", "important");
        });
      } catch (e) {
        // 忽略
      }

      try {
        if (document.body && document.body.style.overflow === "hidden") {
          document.body.style.overflow = "";
        }
        if (
          document.documentElement &&
          document.documentElement.style.overflow === "hidden"
        ) {
          document.documentElement.style.overflow = "";
        }
      } catch (e) {
        // 忽略
      }
    },

    triggerLimitStop(noticeText) {
      const normalized = String(noticeText || "").trim();
      const effectiveText = normalized || "操作频繁，请稍后再试";
      const info = RiskControl.classify(effectiveText);
      // 在关闭弹窗动画结束前先标记待处理风控级别，避免调用方误把本次当成投递成功
      state.riskPending = info.level !== "none" ? info.level : "cooldown";
      if (info.level === "daily_limit") state.limitReached = true;
      RiskControl.handleNotice(effectiveText, "toast");
      this.isHandling = false;
      return true;
    },

    finishClose(limit, noticeLabel, skipCloseLog = false, classification = null, dialogText = "") {
      this.isHandling = false;

      const now = Date.now();
      const riskInfo =
        classification && classification.level
          ? classification
          : limit
          ? RiskControl.classify(dialogText || noticeLabel || "")
          : { level: "none", label: "", autoResume: false };
      if (!skipCloseLog && now - this.lastLogAt > 1200) {
        this.lastLogAt = now;
        const reason = limit
          ? `${riskInfo.label || "风控"}提示`
          : noticeLabel || "页面提示弹窗";
        if (typeof Core !== "undefined" && Core.log) {
          Core.log(`已自动关闭 智联 弹窗（${reason}），保持在当前页`);
        }
      }

      if (limit && riskInfo.level !== "none") {
        const effectiveText =
          dialogText || noticeLabel || (riskInfo.level === "daily_limit" ? "今日沟通已达上限" : "操作频繁，请稍后再试");
        RiskControl.handleNotice(effectiveText, "modal");
      }
    },

    performClose(dialog, limit, noticeLabel) {
      this.isHandling = true;
      const dialogText = String(
        (dialog && (dialog.innerText || dialog.textContent)) || ""
      ).trim();
      const classification = limit
        ? RiskControl.classify(dialogText)
        : { level: "none", label: "", autoResume: false };
      // 同步标记：每日上限直接标记 limitReached；临时风控/验证码标记 riskPending，
      // 确保调用方在弹窗关闭动画结束前也不会把本次误记为投递成功
      if (limit) {
        if (classification.level === "daily_limit") {
          state.limitReached = true;
        } else if (classification.level !== "none") {
          state.riskPending = classification.level;
        }
      }

      // 上限/风控弹窗与沟通进度提示通常只有「好」按钮、没有右上角关闭图标，优先点击确认按钮
      const allowConfirm =
        limit ||
        this.isMilestoneText(
          (dialog && (dialog.innerText || dialog.textContent)) || ""
        );
      const confirmBtn = allowConfirm ? this.findConfirmButton(dialog) : null;
      const closeBtn = confirmBtn || this.findCloseButton(dialog);
      if (closeBtn) {
        this.safeClick(closeBtn);
      } else {
        this.pressEscape();
      }

      const finish = () => {
        this.finishClose(
          limit,
          noticeLabel,
          false,
          classification,
          dialogText
        );
      };

      setTimeout(() => {
        const stillVisible =
          this.isVisible(dialog) && !dialog.hasAttribute("data-bhp-closed");
        if (stillVisible) {
          setTimeout(() => {
            if (
              this.isVisible(dialog) &&
              !dialog.hasAttribute("data-bhp-closed")
            ) {
              this.forceHideDialog(dialog);
            }
            finish();
          }, 250);
        } else {
          finish();
        }
      }, 450);
    },

    tryClose() {
      if (this.isHandling) return false;

      const stayBtn = this.findStayButton();
      if (stayBtn) {
        const dialog = this.findDialogRoot(stayBtn);
        if (dialog) {
          const rawText = String(
            dialog.innerText || dialog.textContent || ""
          ).trim();
          const limit = this.isLimitText(rawText);
          const stayClassification = limit
            ? RiskControl.classify(rawText)
            : { level: "none" };
          if (
            stayClassification.level === "captcha" ||
            stayClassification.level === "security"
          ) {
            if (state.isRunning) RiskControl.handleNotice(rawText, "modal");
            return true;
          }
          this.performClose(
            dialog,
            limit,
            limit ? "" : "继续沟通/留在此页提示"
          );
          return true;
        }
      }

      const limitEl = this.findDialogElementByText((text) =>
        this.isLimitText(text)
      );
      if (limitEl) {
        const dialog = this.findDialogRoot(limitEl);
        if (dialog) {
          const rawText = String(
            dialog.innerText || dialog.textContent || ""
          ).trim();
          const limitInfo = RiskControl.classify(rawText);
          // 验证码 / 安全验证弹窗绝不自动关闭，暂停并提醒人工处理
          if (
            limitInfo.level === "captcha" ||
            limitInfo.level === "security"
          ) {
            if (state.isRunning) RiskControl.handleNotice(rawText, "modal");
            return true;
          }
          this.performClose(dialog, true);
          return true;
        }
      }

      const milestoneEl = this.findDialogElementByText((text) =>
        this.isMilestoneText(text)
      );
      if (milestoneEl) {
        const dialog = this.findDialogRoot(milestoneEl);
        if (dialog) {
          // 120 次等沟通进度提示：只关闭弹窗并继续投递，不当作每日上限停止海投
          this.performClose(dialog, false, "沟通进度提示");
          return true;
        }
      }

      // 真正的风控/上限提示常以 toast 形式出现（如「您的操作过于频繁，休息一会再试吧～」），
      // 没有弹窗容器也没有按钮，需要单独识别并按级别处理（临时冷却 / 每日上限 / 验证码）
      const toastEl = this.findLimitToastElement();
      if (toastEl) {
        const text = String(
          toastEl.innerText || toastEl.textContent || ""
        ).trim();
        return this.triggerLimitStop(text);
      }

      return false;
    },

    maybeCheck() {
      if (this.isHandling) return;
      const now = Date.now();
      if (now - this.lastCheckAt < 400) return;
      this.lastCheckAt = now;
      if (RiskControl.scan()) return;
      this.tryClose();
    },

    start() {
      if (this.started) return;
      this.started = true;

      this.timer = setInterval(() => this.maybeCheck(), 800);

      try {
        this.observer = new MutationObserver(() => {
          if (this.tickScheduled) return;
          this.tickScheduled = true;
          setTimeout(() => {
            this.tickScheduled = false;
            this.maybeCheck();
          }, 160);
        });
        this.observer.observe(document.documentElement, {
          childList: true,
          subtree: true,
        });
      } catch (e) {
        // 忽略
      }

      setTimeout(() => this.maybeCheck(), 600);
    },
  };

  const Core = {
    CONFIG,

    messageObserver: null,
    _listRefreshPending: false,
    lastProcessedMessage: null,
    processingMessage: false,
    currentMonitoredHR: null,
    lastHandledSignatureByHr: new Map(),
    lastAIJudgment: null,
    humanizeState: { actions: 0, nextRest: 6 },
    _humanMousePos: null,

    domCache: {},

    getCachedElement(selector, forceRefresh = false) {
      if (forceRefresh || !this.domCache[selector]) {
        this.domCache[selector] = document.querySelector(selector);
      }
      return this.domCache[selector];
    },

    getCachedElements(selector, forceRefresh = false) {
      if (forceRefresh || !this.domCache[selector + "[]"]) {
        this.domCache[selector + "[]"] = document.querySelectorAll(selector);
      }
      return this.domCache[selector + "[]"];
    },

    clearDomCache() {
      this.domCache = {};
    },

    getJobDetailText() {
      const selectors = [
        ".job-detail .job-sec-text",
        ".job-detail-section .job-sec-text",
        ".job-sec-text:not(.fold-text)",
        ".job-sec-text",
        ".job-detail-container",
        ".job-detail-box",
        ".job-detail",
      ];

      for (const selector of selectors) {
        const element = document.querySelector(selector);
        const text = (element?.innerText || element?.textContent || "").trim();
        if (text) {
          return text;
        }
      }
      return "";
    },

    extractJobInfo(card) {
      try {
        const jobLink = card.querySelector('a[href*="/job_detail/"]');
        if (!jobLink) {
          this.log('未找到职位详情链接');
          return null;
        }

        const href = jobLink.getAttribute('href');
        this.log(`职位链接: ${href}`);

        const jobIdMatch = href.match(/job_detail\/([^.]+)\.html/);
        if (!jobIdMatch) {
          this.log('无法提取jobId');
          return null;
        }

        const jobId = jobIdMatch[1];
        const securityIdMatch = href.match(/securityId=([^&]+)/);
        const securityId = securityIdMatch ? securityIdMatch[1] : null;

        const lidMatch = href.match(/lid=([^&]+)/);
        const lid = lidMatch ? lidMatch[1] : '';

        this.log(`提取信息 - jobId: ${jobId}, securityId: ${securityId ? '已获取' : '未找到'}, lid: ${lid}`);

        return {
          jobId,
          securityId,
          lid
        };
      } catch (error) {
        this.log(`提取职位信息失败: ${error.message}`);
        return null;
      }
    },

    async sendFriendRequest(jobId, securityId, lid) {
      try {
        if (!securityId) {
          throw new Error('缺少securityId参数');
        }

        const timestamp = Date.now();
        const url = `/wapi/zpgeek/friend/add.json?securityId=${encodeURIComponent(securityId)}&jobId=${encodeURIComponent(jobId || '')}&lid=${encodeURIComponent(lid || '')}&_=${timestamp}`;

        const response = await fetch(url, {
          method: 'POST',
          body: 'sessionId='
        });

        const result = await response.json();

        if (result.code === 0) {
          return result;
        } else {
          throw new Error(result.message || '请求失败');
        }
      } catch (error) {
        throw error;
      }
    },

    async startProcessing() {
      let jobListPreloaded = false;

      while (state.isRunning) {
        if (this._listRefreshPending) {
          await this.delay(1000);
          continue;
        }
        if (typeof ForceGate !== "undefined" && ForceGate.started && ForceGate.isBlocked()) {
          ForceGate.stopRunning();
          break;
        }
        const scheduleWait =
          typeof isChatRunContext === "function" && isChatRunContext()
            ? { waiting: false, reason: "", nextAt: 0, startMinutes: null }
            : getDailyScheduleWait();
        if (scheduleWait.waiting) {
          const waitKey = `${scheduleWait.reason}:${scheduleWait.nextAt}`;
          if (!state.scheduleLogged || state.scheduleWaitKey !== waitKey) {
            state.scheduleLogged = true;
            state.scheduleWaitKey = waitKey;
            if (scheduleWait.reason === "weekday") {
              this.log(
                `今天不是投递工作日（已设置：${describeDeliveryWeekdays(
                  settings.deliveryWeekdays
                )}），等待到 ${formatScheduledStartAt(scheduleWait.nextAt)} 自动继续...`
              );
            } else {
              this.log(
                `定时投递：每天 ${formatDailyStartTime(
                  scheduleWait.startMinutes
                )} 开始，将在 ${formatScheduledStartAt(scheduleWait.nextAt)} 自动开始，等待中...`
              );
            }
            updateRunStatus();
          }
          await this.delay(5000);
          continue;
        }
        if (state.scheduleLogged) {
          state.scheduleLogged = false;
          state.scheduleWaitKey = "";
          this.log("已到投递时间/工作日，开始自动投递");
        }
        const hourRule = settings.activeHours || "";
        if (!isWithinActiveHours(hourRule)) {
          if (!state.activeHoursLogged) {
            state.activeHoursLogged = true;
            this.log(
              `当前不在运行时段（${hourRule}），暂停自动操作，等待运行时段内自动继续`
            );
            updateRunStatus();
          }
          await this.delay(5000);
          continue;
        }
        state.activeHoursLogged = false;
        if (!jobListPreloaded && !ZhaopinSite.isChatPage()) {
          jobListPreloaded = true;
          await this.autoScrollJobList();
          if (!state.isRunning) break;
        }
        // 后台标签页 / 最小化 / 息屏时不再暂停：定时器由 Worker 调度，自动流程持续运行
        // 每次循环校验一次 VIP 卡密签名与有效期，防止篡改本地标记
        ActivationManager.refreshActivation();
        if (ZhaopinSite.isChatPage()) await this.handleChatPage();
        else await this.processJobList();
        await this.delay(CONFIG.BASIC_INTERVAL);
      }
    },

    async autoScrollJobList() {
      return new Promise((resolve) => {
        const maxHistory = 3;
        const waitTime = CONFIG.BASIC_INTERVAL;
        let cardCountHistory = [];
        let isStopped = false;

        const getCards = () => ZhaopinSite.getCards();

        const scrollStep = async () => {
          if (isStopped) return;
          const cards = getCards();
          if (cards.length) {
            try {
              cards[cards.length - 1].scrollIntoView({ block: "end" });
            } catch (e) {
              // 忽略滚动异常
            }
          }
          const listScroll = document.querySelector(
            ".jobs-list-scroll, .job-list-panel, [class*='job-list']"
          );
          if (listScroll && listScroll.scrollHeight > listScroll.clientHeight) {
            try {
              listScroll.scrollTop = listScroll.scrollHeight;
            } catch (e) {
              // 忽略滚动异常
            }
          }
          window.scrollTo({
            top: document.documentElement.scrollHeight,
            behavior: "smooth",
          });
          await this.delay(waitTime);

          const currentCount = getCards().length;
          cardCountHistory.push(currentCount);
          if (cardCountHistory.length > maxHistory) cardCountHistory.shift();

          if (
            cardCountHistory.length === maxHistory &&
            new Set(cardCountHistory).size === 1
          ) {
            const loadedMore = await ZhaopinSite.loadMoreJobs();
            if (loadedMore && getCards().length > currentCount) {
              cardCountHistory = [];
              scrollStep();
              return;
            }
            this.log("当前页面职位加载完成，开始沟通");
            resolve(getCards());
            return;
          }
          scrollStep();
        };

        scrollStep();

        this.stopAutoScroll = () => {
          isStopped = true;
          resolve(null);
        };
      });
    },

    async applyZhaopinJob(card, meta) {
      try {
        // 点击卡片标题行（而不是 target=_blank 的 <a>），避免打开新标签页而不选中职位
        const clickTarget =
          card.querySelector(".job-card__title-row") ||
          card.querySelector(".job-card__title-main") ||
          card;
        try {
          clickTarget.scrollIntoView({ block: "center" });
        } catch (e) {
          // 忽略滚动异常
        }
        await this.simulateClick(clickTarget);
        await this.delay(
          CONFIG.OPERATION_INTERVAL * 2 + Math.floor(Math.random() * 500)
        );
        if (!state.isRunning) return false;

        const findActionButton = () => {
          const scope =
            document.querySelector(
              ".job-summary, .summary-planes, .job-detail, [class*='job-detail'], [class*='jobdetail'], main"
            ) || document;
          const candidates = Array.from(
            new Set(
              scope.querySelectorAll(
                "button, a.a-button, .a-button, [role='button']"
              )
            )
          );
          return candidates.find((btn) => {
            const text = (btn.textContent || "")
              .replace(/\s+/g, "")
              .trim();
            if (!text || text.length > 12) return false;
            if (/已投递|继续沟通|查看沟通|已沟通|不合适|不感兴趣|已下线|已关闭/.test(text)) {
              return false;
            }
            return /^(立即投递|立即沟通|投递简历|申请职位|立即申请|投个简历|投简历|立即应聘)$/.test(
              text
            );
          });
        };

        let actionBtn = findActionButton();
        for (let i = 0; i < 8 && !actionBtn; i++) {
          await this.delay(400);
          actionBtn = findActionButton();
        }
        if (!actionBtn) {
          this.log("未找到「立即投递 / 立即沟通」按钮");
          return false;
        }

        await this.simulateClick(actionBtn);
        await this.delay(CONFIG.OPERATION_INTERVAL * 2);
        if (RiskControl.scan()) return false;

        const modalText = Array.from(
          document.querySelectorAll(
            ".a-modal, .el-dialog, [role='dialog'], [class*='dialog'], [class*='modal']"
          )
        )
          .map((el) => el.textContent || "")
          .join(" ");
        if (/请先登录|登录后|扫码登录|登录/ .test(modalText) && /登录/.test(modalText)) {
          this.log("智联招聘提示需要登录，请先登录账号后重试");
          return false;
        }

        const confirmBtn = Array.from(
          document.querySelectorAll(
            ".a-modal button, .el-dialog button, [role='dialog'] button, [class*='dialog'] button, [class*='modal'] button"
          )
        ).find((btn) => {
          const text = (btn.textContent || "").replace(/\s+/g, "").trim();
          if (!text || text.length > 12) return false;
          return /^(确定|确认|确认投递|继续投递|投递|立即投递|同意)$/.test(text);
        });
        if (confirmBtn) {
          await this.simulateClick(confirmBtn);
          await this.delay(CONFIG.OPERATION_INTERVAL);
        }
        if (RiskControl.scan()) return false;

        // 等待成功信号或失败提示
        const result = await new Promise((resolve) => {
          let tries = 0;
          const timer = setInterval(() => {
            tries++;
            if (state.riskPause || state.riskPending || state.limitReached) {
              clearInterval(timer);
              resolve(false);
              return;
            }
            const pageText = document.body.innerText || "";
            if (/投递成功|简历已投递|已投递|已发送简历|沟通成功|已向对方发送/.test(pageText)) {
              clearInterval(timer);
              resolve(true);
              return;
            }
            if (/投递失败|今日.*上限|简历不完整/.test(pageText)) {
              clearInterval(timer);
              resolve(false);
              return;
            }
            if (tries >= 10) {
              clearInterval(timer);
              resolve(true);
            }
          }, 400);
        });
        return (
          result &&
          state.isRunning &&
          !state.riskPause &&
          !state.riskPending &&
          !state.limitReached
        );
      } catch (error) {
        this.log(`智联投递出错: ${error.message}`);
        return false;
      }
    },

    sortJobListByLocationOrder() {
      if (!Array.isArray(state.jobList) || state.jobList.length === 0) {
        return null;
      }
      const useRegion =
        !!state.locationOrderEnabled &&
        Array.isArray(state.locationKeywords) &&
        state.locationKeywords.length > 0;
      const useOnline = state.onlineFirst !== false;
      const useMatch = state.matchSortEnabled !== false;
      if (!useRegion && !useOnline && !useMatch) return null;

      const entries = state.jobList.map((card, index) => {
        const addressText = card.__zlMeta?.location || "";
        let regionIndex = 0;
        if (useRegion) {
          regionIndex = state.locationKeywords.findIndex((keyword) =>
            locationMatches(keyword, addressText)
          );
          if (regionIndex < 0) regionIndex = state.locationKeywords.length;
        }
        return {
          card,
          index,
          regionIndex,
          onlineRank: useOnline ? (JobRanking.isCardOnline(card) ? 0 : 1) : 0,
          score: useMatch
            ? Number(card.__haitouMatchScore?.score) || 0
            : 0,
        };
      });

      entries.sort(
        (a, b) =>
          (useRegion ? a.regionIndex - b.regionIndex : 0) ||
          (useOnline ? a.onlineRank - b.onlineRank : 0) ||
          (useMatch ? b.score - a.score : 0) ||
          a.index - b.index
      );
      state.jobList = entries.map((entry) => entry.card);

      if (!useRegion) return null;
      return state.locationKeywords.map((keyword, index) => ({
        keyword,
        count: entries.filter((entry) => entry.regionIndex === index).length,
      }));
    },

    async advanceTaskQueue() {
      const activeTask = TaskQueue.isManaged()
        ? TaskQueue.getActiveTask()
        : null;
      const finishedName = activeTask?.name || "当前任务";
      const result = TaskQueue.completeActiveTask();
      state.jobList = [];
      state.currentIndex = 0;
      if (result.done) {
        const summary = TaskQueue.getSummary();
        if (summary.isMultiCity) {
          this.log(
            `跨城市任务队列已全部完成：${summary.doneTasks}/${summary.totalTasks} 个任务，成功 ${summary.success}，跳过 ${summary.skipped}，失败 ${summary.failed}`
          );
          NotifyCenter.notify(
            `${RiskControl.platformLabel()} 跨城市任务队列已完成`,
            `共 ${summary.totalTasks} 个任务，成功 ${summary.success}，跳过 ${summary.skipped}，失败 ${summary.failed}，断点已自动归档`,
            { level: "high", type: "info", tag: "queue-completed", sound: true }
          );
        } else {
          this.log("所有岗位沟通完成，恭喜您即将找到理想工作！");
          NotifyCenter.notify(
            `${RiskControl.platformLabel()} 当前页面岗位已全部处理完成`,
            `成功 ${summary.success}，跳过 ${summary.skipped}，失败 ${summary.failed}`,
            { level: "info", type: "info", tag: "queue-completed", sound: false }
          );
        }
        state.isRunning = false;
        updateRunControlButton();
        updateDailyApplyDisplay();
        updateRunStatus();
        renderQueuePanel();
        maybeAutoShutdown("任务队列已完成");
        return result;
      }
      this.log(
        `任务「${finishedName}」已处理完成，进入下一任务「${result.next.name}」`
      );
      if (result.waitingCity) {
        this.log(
          `下一任务是城市「${result.waitingCity}」，正在检查当前页面岗位；若页面没有该城市岗位将暂停提醒`
        );
      }
      updateRunControlButton();
      updateRunStatus();
      renderQueuePanel();
      return result;
    },

    async processJobList() {
      if (typeof ForceGate !== "undefined" && ForceGate.started && ForceGate.isBlocked()) {
        ForceGate.stopRunning();
        return;
      }
      if (!state.jobList || state.jobList.length === 0) {
        const cards = ZhaopinSite.getCards();
        const activeTask = TaskQueue.isManaged()
          ? TaskQueue.getActiveTask()
          : null;
        const queueCity =
          TaskQueue.usesCityQueue() && activeTask ? activeTask.city || "" : "";
        state.stats.scanned += cards.length;
        state.jobList = [];
        let pageCityMatchCount = 0;
        let resumedSkipped = 0;

        cards.forEach((card, index) => {
          const meta = ZhaopinSite.getCardMeta(card, index);
          card.__zlMeta = meta;
          const title = (meta.title || "").toLowerCase();
          const jobKey = TaskQueue.fingerprint({
            jobId: meta.jobId || "",
            title: meta.title || "",
            company: meta.company || "",
            location: meta.location || "",
            salary: meta.salary || "",
          });
          card.__haitouJobKey = jobKey;
          card.__haitouOnline = JobRanking.isOnline({
            online: meta.online === true,
            activeText: meta.activeText || "",
          });

          if (queueCity) {
            if (!locationMatches(queueCity, meta.location)) return;
            pageCityMatchCount++;
          }
          if (TaskQueue.isHandled(jobKey, activeTask?.id)) {
            resumedSkipped++;
            return;
          }

          const skip = (reason) => {
            state.stats.skipped++;
            TaskQueue.markHandled(jobKey, "skipped");
            this.log(`跳过「${meta.title || "未知职位"}」：${reason}`);
          };

          if (
            state.includeKeywords.length > 0 &&
            !state.includeKeywords.some((keyword) => title.includes(keyword))
          ) {
            skip("不符合包含词");
            return;
          }
          if (
            state.excludeKeywords.length > 0 &&
            state.excludeKeywords.some((keyword) => title.includes(keyword))
          ) {
            skip("命中排除词");
            return;
          }
          if (
            state.locationKeywords.length > 0 &&
            !state.locationKeywords.some((keyword) =>
              locationMatches(keyword, meta.location)
            )
          ) {
            skip(`地区不匹配（${meta.location || "未知"}）`);
            return;
          }
          if (
            (state.salaryMin != null || state.salaryMax != null) &&
            !salaryMatches(meta.salary, state.salaryMin, state.salaryMax)
          ) {
            skip(`薪资不匹配（${meta.salary || "未知"}）`);
            return;
          }

          const companyFilterText = String(meta.company || "").toLowerCase();
          if (
            state.companyIncludeKeywords.length > 0 &&
            !state.companyIncludeKeywords.some((keyword) =>
              companyFilterText.includes(keyword)
            )
          ) {
            skip("公司不符合包含词");
            return;
          }
          if (state.companyExcludeKeywords.length > 0) {
            const companyHit = state.companyExcludeKeywords.find((keyword) =>
              companyFilterText.includes(keyword)
            );
            if (companyHit) {
              skip(`公司命中排除词「${companyHit}」`);
              return;
            }
          }

          const filterTags = Array.from(
            new Set(
              (OfficialFilter.getCardTags(card, { jobLabels: meta.tags }) || [])
                .map((tag) => String(tag || "").trim())
                .filter(Boolean)
            )
          );
          const tagsText = filterTags.join(" ").toLowerCase();
          if (
            state.tagIncludeKeywords.length > 0 &&
            !state.tagIncludeKeywords.some((keyword) =>
              tagsText.includes(keyword)
            )
          ) {
            skip("标签不符合包含词");
            return;
          }
          if (state.tagExcludeKeywords.length > 0) {
            const tagHit = state.tagExcludeKeywords.find((keyword) =>
              tagsText.includes(keyword)
            );
            if (tagHit) {
              skip(`标签命中排除词「${tagHit}」`);
              return;
            }
          }

          const officialResult = OfficialFilter.matchCard(
            null,
            { jobLabels: meta.tags },
            isVipActive() ? settings.officialExperience : "不限",
            isVipActive() ? settings.officialEducation : "不限"
          );
          if (!officialResult.match) {
            skip(officialResult.reason);
            return;
          }

          if (
            state.activation.isActivated &&
            settings.excludeHeadhunters &&
            /(猎头|人力资源服务|猎聘)/.test(`${meta.company} ${meta.tags.join(" ")}`)
          ) {
            skip("猎头职位");
            return;
          }

          if (
            state.activation.isActivated &&
            settings.dedupeCompanies &&
            meta.company &&
            ApplicationStore.isCompanyApplied(meta.company)
          ) {
            skip(`公司「${meta.company}」已投递过（本地缓存去重）`);
            return;
          }

          card.__haitouMatchScore = JobRanking.computeScore({
            title: meta.title || "",
            company: meta.company || "",
            location: meta.location || "",
            salary: meta.salary || "",
            tags: filterTags,
            activeText: meta.activeText || "",
            online: meta.online === true,
          });
          state.jobList.push(card);
        });

        if (queueCity && pageCityMatchCount === 0) {
          state.jobList = [];
          TaskQueue.setWaitingCity(queueCity);
          this.log(
            `当前页面未找到「${queueCity}」的岗位，已暂停并保存断点；请将城市切换为「${queueCity}」后点击「继续海投」`
          );
          pauseRunForWaitingCity(queueCity);
          return;
        }
        if (queueCity) {
          const previousWaiting = TaskQueue.clearWaiting();
          if (previousWaiting) {
            this.log(`已检测到「${queueCity}」岗位，继续执行任务队列`);
          }
        }
        if (resumedSkipped > 0) {
          this.log(
            `断点续投：跳过 ${resumedSkipped} 个已处理岗位（当前任务「${
              activeTask?.name || queueCity || "全部地区"
            }」）`
          );
        }

        const locationOrderCounts = this.sortJobListByLocationOrder();
        updateDashboard();

        if (!state.jobList.length) {
          if (TaskQueue.isManaged()) {
            await this.advanceTaskQueue();
            return;
          }
          this.log(`没有符合条件的职位（共扫描 ${cards.length} 个）`);
          toggleProcess();
          return;
        }

        this.log(
          `筛选完成：扫描 ${cards.length} 个，符合条件 ${state.jobList.length} 个`
        );
        if (locationOrderCounts && locationOrderCounts.length) {
          this.log(
            `地区顺序已生效：${locationOrderCounts
              .map((item) => `${item.keyword} ${item.count} 个`)
              .join(" → ")}`
          );
        }
        const rankingSummary = JobRanking.summarize(state.jobList);
        this.log(
          `智能排序：HR 在线优先 ${
            state.onlineFirst !== false
              ? `开启（在线 ${rankingSummary.online} 个）`
              : "关闭"
          }，匹配度排序 ${
            state.matchSortEnabled !== false
              ? `开启（最高 ${rankingSummary.topScore} 分）`
              : "关闭"
          }`
        );
      }

      if (state.currentIndex >= state.jobList.length) {
        if (!ZhaopinSite.isChatPage() && ZhaopinSite.getCards().length) {
          const loadedMore = await ZhaopinSite.loadMoreJobs();
          if (loadedMore && state.isRunning) {
            state.currentIndex = 0;
            state.jobList = [];
            this.log(
              `岗位列表触底后已加载更多岗位（当前共 ${ZhaopinSite.getCards().length} 个），继续筛选投递`
            );
            return;
          }
          if (this.maybeAutoRefreshList()) return;
        }
        if (TaskQueue.isManaged()) {
          await this.advanceTaskQueue();
        } else {
          this.resetCycle();
          state.jobList = [];
        }
        return;
      }

      if (isDailyApplyLimitReached()) {
        if (TaskQueue.isManaged()) TaskQueue.syncStats();
        this.log(
          `今日投递已达上限（${getDailyApplyCount()}/${getDailyApplyLimit()}），自动停止`
        );
        updateDailyApplyDisplay();
        toggleProcess();
        maybeAutoShutdown("达到每日投递上限");
        return;
      }

      await this.randomDelay();
      if (!state.isRunning || state.limitReached || state.riskPause) return;

      const currentCard = state.jobList[state.currentIndex];
      const meta =
        currentCard.__zlMeta || ZhaopinSite.getCardMeta(currentCard, 0);
      const currentTitle = meta.title || "未知职位";
      const currentJobKey = currentCard.__haitouJobKey || "";
      const markCurrentHandled = (status) => {
        if (currentJobKey && TaskQueue.isManaged()) {
          TaskQueue.markHandled(currentJobKey, status);
        }
      };

      if (
        state.activation.isActivated &&
        settings.dedupeCompanies &&
        meta.company &&
        ApplicationStore.isCompanyApplied(meta.company)
      ) {
        state.stats.skipped++;
        state.currentIndex++;
        markCurrentHandled("skipped");
        updateDashboard();
        this.log(
          `跳过「${currentTitle}」：公司「${meta.company}」已投递过（本地缓存去重）`
        );
        return;
      }

      state.currentIndex++;
      state.stats.matched++;
      updateDashboard();
      this.log(
        `正在投递：${state.currentIndex}/${state.jobList.length}，${currentTitle}，公司「${
          meta.company || "未知"
        }」，地区「${meta.location || "未知"}」，薪资「${
          meta.salary || "未知"
        }」`
      );

      try {
        const result = await this.applyZhaopinJob(currentCard, meta);
        const delivered =
          result &&
          state.isRunning &&
          !state.limitReached &&
          !state.riskPause &&
          !state.riskPending;
        if (delivered) {
          state.stats.success++;
          markCurrentHandled("success");
          const dailyCount = incrementDailyApplyCount();
          updateDashboard();
          updateDailyApplyDisplay();

          try {
            ApplicationStore.recordApplication({
              jobId: meta.jobId || "",
              title: currentTitle,
              company: meta.company || "",
              location: meta.location || "",
              salary: meta.salary || "",
            });
          } catch (recordError) {
            this.log(`记录投递数据失败: ${recordError.message}`);
          }

          const dailyLimit = getDailyApplyLimit();
          const dailyText =
            dailyLimit > 0
              ? `，今日已投 ${dailyCount}/${dailyLimit}`
              : `，今日已投 ${dailyCount}`;
          this.log(`投递成功「${currentTitle}」${dailyText}`);

          if (isDailyApplyLimitReached()) {
            if (TaskQueue.isManaged()) TaskQueue.syncStats();
            this.log("今日投递已达上限，自动停止");
            toggleProcess();
            maybeAutoShutdown("达到每日投递上限");
          }
        } else if (state.riskPause || state.limitReached || state.riskPending) {
          this.log(
            `本次投递因风控提示暂停「${currentTitle}」，未计入成功`
          );
        } else if (state.isRunning) {
          state.stats.failed++;
          updateDashboard();
          markCurrentHandled("failed");
          this.log(`投递失败「${currentTitle}」：未找到可用的投递/沟通入口`);
        }

        await this.delay(CONFIG.OPERATION_INTERVAL);
      } catch (error) {
        if (!state.riskPause && !state.limitReached) {
          state.stats.failed++;
          updateDashboard();
          markCurrentHandled("failed");
        }
        this.log(`投递失败「${currentTitle}」：${error.message}`);
      }

      // 拟人化节奏：按随机间隔安排休息，降低高频机械化操作特征
      await this.humanizePacing("apply");
    },


    async handleGreetingModal() {
      // 优先交给弹窗守护逻辑点击关闭按钮，绝不点击“继续沟通 / 留在此页”按钮，避免被带到聊天页
      for (let i = 0; i < 12; i++) {
        await this.delay(250);
        if (BOSSModalGuard.isHandling) return;
        if (BOSSModalGuard.tryClose()) return;
        if (!state.isRunning) return;
      }
    },

    maybeAutoRefreshList() {
      if (state.resumeEnabled === false) return false;
      let info = null;
      try {
        info = JSON.parse(localStorage.getItem("zlListAutoRefreshState") || "null");
      } catch (e) {
        info = null;
      }
      const today = getToday();
      if (!info || info.day !== today) info = { day: today, count: 0, at: 0 };
      const now = Date.now();
      if (now - (Number(info.at) || 0) < 90000 || (Number(info.count) || 0) >= 3) {
        this.log("岗位列表触底后仍未加载新岗位，请手动刷新页面后点击「继续海投」");
        return false;
      }
      info.count = (Number(info.count) || 0) + 1;
      info.at = now;
      try {
        localStorage.setItem("zlListAutoRefreshState", JSON.stringify(info));
        sessionStorage.setItem("zlAutoResumeAfterRefresh", "1");
      } catch (e) {
        // 忽略存储异常
      }
      this._listRefreshPending = true;
      this.log(
        `岗位列表触底且未加载新岗位，正在自动刷新页面并续投（今日第 ${info.count}/3 次）...`
      );
      try {
        NotifyCenter.notify(
          "岗位列表触底",
          "未加载到更多岗位，正在自动刷新页面并继续投递",
          { level: "info", type: "info", tag: "auto-refresh-list", sound: false }
        );
      } catch (e) {
        // 忽略提醒异常
      }
      setTimeout(() => {
        try {
          location.reload();
        } catch (e) {
          this._listRefreshPending = false;
        }
      }, 700);
      return true;
    },

    async handleChatPage() {
      if (typeof ForceGate !== "undefined" && ForceGate.started && ForceGate.isBlocked()) {
        ForceGate.stopRunning();
        return;
      }
      const latestChatLi = await this.waitForElement(this.getLatestChatLi, 3000);
      const chatInfo = this.getCurrentChatInfo();
      const hrKey = (chatInfo.hrKey || "zhilian-chat").toLowerCase();

      if (hrKey && this.hasReadReceiptInChat && this.hasReadReceiptInChat()) {
        ApplicationStore.markRead({
          ...chatInfo,
          hrKey,
          jobTitle: this.getPositionName() || "",
        });
      }

      if (this.currentMonitoredHR === hrKey && this.messageObserver) {
        if (isVipActive() && settings.autoReply && state.isRunning && !this.processingMessage) {
          this.handleNewMessage(hrKey).catch((error) => {
            this.log(`处理消息出错: ${error.message}`);
          });
        }
        return;
      }

      this.currentMonitoredHR = hrKey;
      this.resetMessageState();

      if (this.messageObserver) {
        this.messageObserver.disconnect();
        this.messageObserver = null;
      }

      if (
        isVipActive() &&
        settings.communicationIncludeKeywords &&
        settings.communicationIncludeKeywords.trim()
      ) {
        const positionName = this.getPositionName();
        const includeKeywords = settings.communicationIncludeKeywords
          .toLowerCase()
          .split(/[，,]/)
          .map((kw) => kw.trim())
          .filter((kw) => kw.length > 0);
        const positionNameLower = (positionName || "").toLowerCase();
        const isMatch = includeKeywords.some((keyword) =>
          positionNameLower.includes(keyword)
        );
        if (positionName && !isMatch) {
          this.log(`跳过岗位，不含关键词[${includeKeywords.join(", ")}]`);
          return;
        }
      }

      let allowReplyAfterIntro = false;

      if (latestChatLi && !latestChatLi.classList.contains("last-clicked")) {
        allowReplyAfterIntro = !state.hrInteractions.sentGreetingsHRs.has(hrKey);
        const clickTarget =
          latestChatLi.querySelector(".figure, .avatar, [class*='avatar'], [class*='figure']") ||
          latestChatLi;
        await this.simulateClick(clickTarget);
        latestChatLi.classList.add("last-clicked");
        await this.delay(CONFIG.OPERATION_INTERVAL);
        await HRInteractionManager.handleHRInteraction(hrKey);
      }

      await this.setupMessageObserver(hrKey);

      if (isVipActive() && settings.autoReply && state.isRunning) {
        this.handleNewMessage(hrKey, {
          immediate: true,
          allowTrailingSelf: allowReplyAfterIntro,
        }).catch((error) => {
          this.log(`处理消息出错: ${error.message}`);
        });
      } else if (FollowUpManager.getConfig().enabled && state.isRunning) {
        this.tryAutoFollowUp(hrKey).catch((error) => {
          this.log(`处理消息出错: ${error.message}`);
        });
      }
    },

    async scrollUserList() {
      const userListContent = document.querySelector(".user-list-content");
      if (userListContent) {
        const totalHeight = userListContent.scrollHeight;
        const clientHeight = userListContent.clientHeight;
        const maxScrollTop = totalHeight - clientHeight;

        if (maxScrollTop <= 0) {
          return;
        }

        const scrollSteps = Math.floor(Math.random() * 3) + 3;

        for (let i = 0; i < scrollSteps; i++) {
          const randomTop = Math.floor(Math.random() * maxScrollTop);

          userListContent.scrollTo({
            top: randomTop,
            behavior: "smooth",
          });

          const randomDelay = Math.floor(Math.random() * 2000) + 1000;
          await this.delay(randomDelay);
        }

        const finalPosition = Math.random() > 0.5 ? maxScrollTop : 0;
        userListContent.scrollTo({
          top: finalPosition,
          behavior: "smooth",
        });
      }
    },

    resetMessageState() {
      this.lastProcessedMessage = null;
      this.processingMessage = false;
    },

    async setupMessageObserver(hrKey) {
      const chatContainer = await this.waitForElement(() => zlGetChatContainer(), 4000);
      if (!chatContainer) return;

      this.messageObserver = new MutationObserver((mutations) => {
        let hasNewMessage = false;
        for (const mutation of mutations) {
          if (
            mutation.type !== "childList" ||
            mutation.addedNodes.length === 0
          ) {
            continue;
          }
          for (const node of mutation.addedNodes) {
            if (node.nodeType !== 1) continue;
            if (
              zlIsFriendMessage(node) ||
              node.querySelector?.(".item-friend, [class*='friend'], [class*='receive'], [class*='message-item'], [class*='msg-item']")
            ) {
              hasNewMessage = true;
              break;
            }
          }
          if (hasNewMessage) break;
        }

        if (hasNewMessage) {
          this.handleNewMessage(hrKey).catch((error) => {
            this.log(`处理消息出错: ${error.message}`);
          });
        }
      });

      this.messageObserver.observe(chatContainer, {
        childList: true,
        subtree: true,
      });
    },

    hasReadReceiptInChat() {
      try {
        const container = document.querySelector(".chat-message .im-list, .chat-message");
        if (!container) return false;
        const statusNodes = container.querySelectorAll(
          '[class*="status"], [class*="read"], [class*="state"], .message-state'
        );
        for (const node of statusNodes) {
          const text = (node.textContent || "").replace(/\s+/g, "");
          if (!text || text.length > 12) continue;
          if (/已读|全部已读/.test(text) && !/未读/.test(text)) return true;
        }
        const selfNodes = container.querySelectorAll(
          ".item-myself, [class*='myself'], [class*='message-self']"
        );
        for (const node of selfNodes) {
          const text = (node.textContent || "").replace(/\s+/g, "");
          if (/已读$/.test(text) && !/未读/.test(text)) return true;
        }
      } catch (e) {
        // 忽略读取状态识别异常
      }
      return false;
    },

    getChatMessageNodes() {
      return zlGetChatMessageNodes();
    },

    getLastConversationMessage() {
      const nodes = this.getChatMessageNodes();
      for (let i = nodes.length - 1; i >= 0; i--) {
        const el = nodes[i];
        const isFriend = zlIsFriendMessage(el);
        const isSelf = zlIsSelfMessage(el);
        if (!isFriend && !isSelf) continue;
        return {
          role: isFriend ? "friend" : "self",
          el,
          text: AIService.extractMessageText(el),
        };
      }
      return null;
    },

    getCurrentChatInfo() {
      try {
        const li = this.getLatestChatLi();
        let hrName = (
          li?.querySelector(".name-text, [class*='name-text'], [class*='hr-name'], [class*='nick']")?.textContent ||
          ""
        ).replace(/\s+/g, " ").trim();
        let company = (
          li?.querySelector(
            ".name-box span:nth-child(2), [class*='company-name'], [class*='company']"
          )?.textContent || ""
        ).replace(/\s+/g, " ").trim();
        if (!hrName) {
          const header = document.querySelector(
            "[class*='chat-header'] [class*='name'], [class*='chat-title'] [class*='name'], [class*='conversation-header'] [class*='name'], .chat-header, [class*='chat-header']"
          );
          hrName = (header?.textContent || "").replace(/\s+/g, " ").trim().slice(0, 30);
        }
        const hrKey =
          hrName || company
            ? `${hrName || "未知"}-${company}`.toLowerCase()
            : "";
        return { hrName, company, hrKey };
      } catch (e) {
        return { hrName: "", company: "", hrKey: "" };
      }
    },

    async handleNewMessage(hrKey, options = {}) {
      if (typeof ForceGate !== "undefined" && ForceGate.started && ForceGate.isBlocked()) {
        return;
      }
      if (!state.isRunning) return;
      if (this.processingMessage) return;
      // 已拒绝/已婉拒结束的对话不再打扰
      if (hrKey && ApplicationStore.isConversationEnded(hrKey)) return;

      this.processingMessage = true;

      try {
        await this.delay(options.immediate ? 250 : CONFIG.OPERATION_INTERVAL);
        if (hrKey && ApplicationStore.isConversationEnded(hrKey)) return;

        const getLatestFriendInfo = () => {
          const nodes = this.getChatMessageNodes();
          for (let i = nodes.length - 1; i >= 0; i--) {
            const el = nodes[i];
            const isFriend = zlIsFriendMessage(el);
            const isSelf = zlIsSelfMessage(el);
            if (!isFriend && !isSelf) continue;
            if (isSelf) {
              if (!options.allowTrailingSelf) return null;
              continue;
            }
            return {
              role: "friend",
              el,
              text: AIService.extractMessageText(el),
            };
          }
          return null;
        };

        let lastInfo = getLatestFriendInfo();
        if (!lastInfo) {
          await this.tryAutoFollowUp(hrKey);
          return;
        }

        const chatInfo = this.getCurrentChatInfo();
        const meta = {
          hrKey,
          company: chatInfo.company || "",
          hrName: chatInfo.hrName || "",
          jobTitle: this.getPositionName() || "",
        };

        // 卡片消息（如“同意交换联系方式 / 请求简历”）
        if (lastInfo.el?.querySelector?.(".message-card-wrap")) {
          const friendCount = this.getChatMessageNodes().filter((el) =>
            zlIsFriendMessage(el)
          ).length;
          const cardSignature = `${friendCount}:card`;
          if (this.lastHandledSignatureByHr.get(hrKey) !== cardSignature) {
            this.lastHandledSignatureByHr.set(hrKey, cardSignature);
            const cardResult = await HRInteractionManager.handleCardMessage(hrKey);
            if (cardResult && cardResult.handled && cardResult.type === "resume") {
              state.hrInteractions.sentResumeHRs.add(hrKey);
              StatePersistence.saveState();
              ApplicationStore.markResumeSent(meta);
            } else if (!cardResult || !cardResult.handled) {
              this.log("收到 HR 卡片消息，但未能自动处理");
            }
          }
          await this.delay(CONFIG.OPERATION_INTERVAL);
          return;
        }

        let cleanedMessage = this.cleanMessage(lastInfo.text);
        if (!cleanedMessage) {
          await this.delay(400);
          lastInfo = getLatestFriendInfo();
          if (!lastInfo) return;
          cleanedMessage = this.cleanMessage(lastInfo.text);
        }
        if (!cleanedMessage) return;

        // 等待文本稳定，避免消息还没填充完就调用 AI
        await this.delay(CONFIG.DELAYS.MEDIUM_SHORT);
        const refreshed = getLatestFriendInfo();
        if (!refreshed) return;
        const refreshedText = this.cleanMessage(refreshed.text);
        if (refreshedText) {
          lastInfo = refreshed;
          cleanedMessage = refreshedText;
        }

        const friendCount = this.getChatMessageNodes().filter((el) =>
          zlIsFriendMessage(el)
        ).length;
        const signature = `${friendCount}:${cleanedMessage}`;
        if (
          !options.force &&
          this.lastHandledSignatureByHr.get(hrKey) === signature
        ) {
          return;
        }
        if (this.lastProcessedMessage === signature) return;

        this.lastHandledSignatureByHr.set(hrKey, signature);
        this.lastProcessedMessage = signature;
        this.log(`收到 HR 消息: ${cleanedMessage.slice(0, 80)}`);

        const alertWho = [meta.hrName || "HR", meta.company]
          .filter(Boolean)
          .join(" · ");

        // 0) 已人工接管的会话：不再自动回复/发简历，只在关键消息时提醒人工
        const activeTakeover = hrKey ? TakeoverManager.get(hrKey) : null;
        if (activeTakeover) {
          const takeoverKeyInfo = KeyMessageDetector.detect(cleanedMessage);
          if (takeoverKeyInfo) {
            TakeoverManager.noteKeyMessage(hrKey, {
              ...meta,
              reason: takeoverKeyInfo.label,
              message: cleanedMessage,
              source: "keyword",
            });
            this.log(
              `人工接管会话收到关键消息（${takeoverKeyInfo.label}）：${cleanedMessage.slice(0, 60)}`
            );
            NotifyCenter.notify(
              `关键消息 · ${takeoverKeyInfo.label}（人工接管中）`,
              `${alertWho}：${cleanedMessage.slice(0, 60)}`,
              {
                level: "high",
                type: "info",
                tag: `key-${hrKey || "hr"}`,
                sound: true,
              }
            );
          } else {
            this.log("该会话已由人工接管，跳过自动处理与回复");
          }
          updateTakeoverUI();
          updateRunStatus();
          await this.delay(CONFIG.DELAYS.MEDIUM_SHORT);
          return;
        }

        // 1) 自动识别 HR 拒绝消息：只记录不回复，结束对话
        const rejection = RejectionDetector.detect(cleanedMessage);
        if (rejection.rejected) {
          const rejectionType =
            rejection.type === "decline" ? "decline" : "hr_rejected";
          const rejectionLabel = rejectionType === "decline" ? "婉拒" : "拒绝";
          const record = ApplicationStore.recordRejection({
            ...meta,
            reason: rejection.reason,
            message: cleanedMessage,
            type: rejectionType,
          });
          ApplicationStore.markConversationEnded(
            hrKey,
            rejectionType,
            rejection.reason
          );
          this.log(
            `识别到 HR ${rejectionLabel}（${rejection.keyword}）${
              record && record.company ? `，已记录「${record.company}」` : ""
            }，结束对话不再打扰`
          );
          await this.delay(CONFIG.DELAYS.MEDIUM_SHORT);
          return;
        }

        // 1.5) 关键消息识别：面试/到岗/联系方式/录用/薪资等，提醒并可按设置转人工接管
        const keyInfo = KeyMessageDetector.detect(cleanedMessage);
        if (keyInfo) {
          this.log(
            `关键消息提醒（${keyInfo.label}）：${cleanedMessage.slice(0, 60)}`
          );
          NotifyCenter.notify(
            `关键消息 · ${keyInfo.label}`,
            `${alertWho}：${cleanedMessage.slice(0, 60)}`,
            {
              level: "high",
              type: "info",
              tag: `key-${hrKey || "hr"}`,
              sound: true,
            }
          );
          if (isVipActive() && settings.autoTakeoverOnKeyMessage !== false && hrKey) {
            TakeoverManager.noteKeyMessage(hrKey, {
              ...meta,
              hrKey,
              reason: keyInfo.label,
              message: cleanedMessage,
              source: "keyword",
              hrName: meta.hrName || "",
              company: meta.company || "",
              jobTitle: meta.jobTitle || "",
            });
            this.log(
              "已自动转人工接管并暂停该会话的自动回复，请人工跟进 HR 的关键消息"
            );
            updateTakeoverUI();
            updateRunStatus();
            await this.delay(CONFIG.DELAYS.MEDIUM_SHORT);
            return;
          }
        }

        // 2) HR 提到“简历”：自动同意简历请求卡片或智能匹配发送附件简历
        if (/简历|附件/.test(cleanedMessage)) {
          const handledResume = await HRInteractionManager.handleResumeMention(
            hrKey,
            cleanedMessage,
            meta
          );
          if (handledResume) {
            await this.delay(CONFIG.DELAYS.MEDIUM_SHORT);
            return;
          }
        }

        // 3) AI 结构化判断并回复
        if (isVipActive() && settings.autoReply) {
          await this.aiReply(cleanedMessage, meta);
        }

        await this.humanizePacing("chat");
        await this.delay(CONFIG.DELAYS.MEDIUM_SHORT);
      } catch (error) {
        this.log(`处理消息出错: ${error.message}`);
      } finally {
        this.processingMessage = false;

        // 处理期间如果又收到新消息，补一次检查，避免连续消息被漏掉
        if (
          isVipActive() &&
          state.isRunning &&
          settings.autoReply &&
          !(hrKey && ApplicationStore.isConversationEnded(hrKey))
        ) {
          const last = this.getLastConversationMessage();
          if (last && last.role === "friend") {
            const friendCount = this.getChatMessageNodes().filter((el) =>
              zlIsFriendMessage(el)
            ).length;
            const text = this.cleanMessage(last.text);
            const signature = `${friendCount}:${text}`;
            if (
              text &&
              this.lastHandledSignatureByHr.get(hrKey) !== signature
            ) {
              setTimeout(() => {
                if (
                  state.isRunning &&
                  !this.processingMessage &&
                  !ApplicationStore.isConversationEnded(hrKey)
                ) {
                  this.handleNewMessage(hrKey, { immediate: true }).catch(
                    () => {}
                  );
                }
              }, CONFIG.DELAYS.MEDIUM_SHORT);
            }
          }
        }
      }
    },

    async tryAutoFollowUp(hrKey, forcedRecord = null) {
      try {
        if (typeof ForceGate !== "undefined" && ForceGate.started && ForceGate.isBlocked()) return false;
        const cfg = FollowUpManager.getConfig();
        if (!cfg.enabled) return false;
        const last = this.getLastConversationMessage ? this.getLastConversationMessage() : null;
        if (!last || last.role !== "self") return false;
        const chatInfo = this.getCurrentChatInfo ? this.getCurrentChatInfo() : { hrName: "", company: "" };
        const meta = {
          hrKey,
          hrName: chatInfo.hrName || "",
          company: chatInfo.company || "",
          jobTitle: (this.getPositionName && this.getPositionName()) || "",
        };
        const record = forcedRecord || FollowUpManager.findDueRecordForChat(meta);
        if (!record) return false;
        const signature = `${hrKey}|${record.id}`;
        if (!this._followUpAttempts) this._followUpAttempts = new Set();
        if (this._followUpAttempts.has(signature)) return false;
        const todayCount = FollowUpManager.getTodayCount();
        if (cfg.maxPerDay > 0 && todayCount >= cfg.maxPerDay) {
          if (!this._followUpLimitLogged) {
            this._followUpLimitLogged = true;
            this.log(`今日自动跟进已达上限（${cfg.maxPerDay}），剩余待跟进 ${FollowUpManager.getDueRecords().length} 个`);
          }
          return false;
        }
        this._followUpAttempts.add(signature);
        const label = `${record.company || meta.company || "未知公司"} · ${record.title || meta.jobTitle || "岗位"}`;
        this.log(`检测到投递已满 ${cfg.days} 天仍未回复：「${label}」，正在发送跟进消息...`);
        const sent = await HRInteractionManager.sendCustomReply(cfg.message);
        if (sent) {
          FollowUpManager.markFollowUp(record, cfg.message);
          this.log(`自动跟进已发送「${label}」，今日已跟进 ${todayCount + 1} 个`);
          try {
            if (typeof renderAnalyticsPanel === "function") renderAnalyticsPanel();
          } catch (e) {
            // ignore
          }
        } else {
          this._followUpAttempts.delete(signature);
          this.log(`自动跟进发送失败：「${label}」，稍后可重试`);
        }
        return sent;
      } catch (error) {
        this.log(`自动跟进出错：${(error && error.message) || error}`);
        return false;
      }
    },

    getChatListItems() {
      try {
        const seen = new Set();
        const out = [];
        const push = (el) => {
          if (!el || seen.has(el)) return;
          try {
            if (el.closest && el.closest("#boss-pro-panel")) return;
            const rect = el.getBoundingClientRect();
            if (!rect || rect.width < 20 || rect.height < 16) return;
            const text = String(el.innerText || el.textContent || "")
              .replace(/[\u200B-\u200D\u2060\uFEFF]/g, "")
              .replace(/\s+/g, " ")
              .trim();
            if (!text) return;
            seen.add(el);
            out.push({ el, text });
          } catch (e) {
            // 忽略单个节点异常
          }
        };
        document.querySelectorAll('ul[role="group"] li[role="listitem"]').forEach((li) => {
          if (li.querySelector(".friend-content-warp, .name-text, .name-box")) push(li);
        });
        if (!out.length) {
          document.querySelectorAll(".chat-item, [class*='session-item'], [class*='conversation-item'], [class*='chat-item']").forEach(push);
        }
        return out;
      } catch (e) {
        return [];
      }
    },

    getChatListScrollContainer() {
      try {
        const selectors = [
          ".user-list-content",
          "[class*='session-list']",
          "[class*='chat-list']",
          "[class*='conversation-list']",
          "[class*='contact-list']",
        ];
        for (const sel of selectors) {
          let nodes = [];
          try {
            nodes = Array.from(document.querySelectorAll(sel));
          } catch (e) {
            nodes = [];
          }
          for (const el of nodes) {
            if (el.closest && el.closest("#boss-pro-panel")) continue;
            if (el.scrollHeight > el.clientHeight + 20) {
              try {
                const st = window.getComputedStyle(el);
                if (/(auto|scroll|overlay)/.test(st.overflowY || "")) return el;
              } catch (e) {
                // 忽略
              }
            }
          }
        }
      } catch (e) {
        // 忽略
      }
      return null;
    },

    canRunFollowUpBatch() {
      try {
        return typeof isChatRunContext === "function" && isChatRunContext();
      } catch (e) {
        return false;
      }
    },

    matchFollowUpRecord(record, itemText) {
      try {
        if (!record || !itemText) return 0;
        const plain = (s) => String(s || "").replace(/[\s\u200B-\u200D\u2060\uFEFF]/g, "").toLowerCase();
        const compact = (s) => String(s || "").replace(/[\s\u200B-\u200D\u2060\uFEFF（）()【】\[\]{}·•,，.。;；:：\-_/\\|｜'"“”‘’]/g, "").toLowerCase();
        const itemCompact = compact(itemText);
        const itemPlain = plain(itemText);
        if (!itemCompact) return 0;
        const companyKey = record.companyKey || ApplicationStore.normalizeCompany(record.company || "");
        const titleKey = ApplicationStore.normalizeTitle(record.title || record.jobTitle || "");
        const hrName = plain(record.hrName || "");
        let score = 0;
        let companyMatched = false;
        let titleMatched = false;
        let hrMatched = false;
        const companyRaw = compact(record.company || "");
        if (companyKey && companyKey.length >= 2 && itemCompact.includes(companyKey)) {
          companyMatched = true;
          score += 5;
        } else if (companyRaw && companyRaw.length >= 2 && itemCompact.includes(companyRaw)) {
          companyMatched = true;
          score += 5;
        } else if (companyKey && companyKey.length >= 4) {
          const core = companyKey.replace(/(分公司|子公司|研究院|工作室|中心|事业部)$/g, "");
          if (core.length >= 4 && itemCompact.includes(core)) {
            companyMatched = true;
            score += 4;
          }
        }
        if (titleKey && titleKey.length >= 2 && itemPlain.includes(titleKey)) {
          titleMatched = true;
          score += 3;
        }
        if (hrName && hrName.length >= 2 && itemPlain.includes(hrName)) {
          hrMatched = true;
          score += 1;
        }
        if (companyKey) {
          if (!companyMatched && !(titleMatched && hrMatched)) return 0;
        } else if (!titleMatched && !hrMatched) {
          return 0;
        }
        return score;
      } catch (e) {
        return 0;
      }
    },

    async runFollowUpBatch() {
      if (this._followUpBatchRunning) return;
      if (typeof ForceGate !== "undefined" && ForceGate.started && ForceGate.isBlocked()) return;
      if (typeof FollowUpManager === "undefined") return;
      const cfg = FollowUpManager.getConfig();
      if (!cfg.enabled) return;
      if (!this.canRunFollowUpBatch || !this.canRunFollowUpBatch()) return;
      if (Date.now() < (this._followUpBatchCooldownUntil || 0)) return;
      const initialDue = FollowUpManager.getDueRecords();
      if (!initialDue.length) return;
      this._followUpBatchRunning = true;
      const attempted = new Set();
      let processed = 0;
      let scrollTries = 0;
      try {
        const todayCount = FollowUpManager.getTodayCount();
        const quota = cfg.maxPerDay > 0 ? Math.max(0, cfg.maxPerDay - todayCount) : 200;
        if (quota <= 0) {
          if (!this._followUpLimitLogged) {
            this._followUpLimitLogged = true;
            this.log(`自动跟进：今日已达上限（${cfg.maxPerDay}），剩余待跟进 ${initialDue.length} 个`);
          }
          return;
        }
        this._followUpLimitLogged = false;
        this.log(`自动跟进：发现 ${initialDue.length} 个待跟进会话，开始自动逐个处理...`);
        const scroller = typeof this.getChatListScrollContainer === "function" ? this.getChatListScrollContainer() : null;
        if (scroller) {
          try {
            scroller.scrollTop = 0;
            scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
          } catch (e) {
            // 忽略
          }
          await this.delay(700);
        }
        const maxSteps = Math.min(80, Math.max(quota * 4 + 8, 16));
        for (let step = 0; step < maxSteps && processed < quota; step++) {
          if (typeof ForceGate !== "undefined" && ForceGate.started && ForceGate.isBlocked()) break;
          const due = FollowUpManager.getDueRecords();
          if (!due.length) break;
          const items = this.getChatListItems ? this.getChatListItems() : [];
          let best = null;
          for (const item of items) {
            if (!item || !item.text) continue;
            for (const record of due) {
              if (!record || attempted.has(record.id)) continue;
              const score = this.matchFollowUpRecord(record, item.text);
              if (score > 0 && (!best || score > best.score)) best = { item, record, score };
            }
          }
          if (!best) {
            const container = typeof this.getChatListScrollContainer === "function" ? this.getChatListScrollContainer() : null;
            if (container && scrollTries < 10) {
              const atBottom = container.scrollTop + container.clientHeight >= container.scrollHeight - 4;
              if (!atBottom) {
                container.scrollTop = Math.min(container.scrollHeight, container.scrollTop + Math.max(180, Math.floor(container.clientHeight * 0.8)));
                container.dispatchEvent(new Event("scroll", { bubbles: true }));
                scrollTries += 1;
                await this.delay(900);
                continue;
              }
            }
            this._followUpBatchCooldownUntil = Date.now() + 60000;
            this.log(`自动跟进：当前会话列表未找到匹配的待跟进会话（剩余 ${due.length} 个），稍后再试`);
            break;
          }
          attempted.add(best.record.id);
          const label = `${best.record.company || "未知公司"} · ${best.record.title || "岗位"}`;
          this.log(`自动跟进：打开待跟进会话「${label}」...`);
          try {
            const clickTarget = best.item.el.querySelector(".figure, .avatar, [class*='avatar'], img") || best.item.el;
            await this.simulateClick(clickTarget);
          } catch (e) {
            // 忽略单个会话点击异常
          }
          await this.delay(1600 + Math.floor(Math.random() * 800));
          let waited = 0;
          while (waited < 5000) {
            const last = this.getLastConversationMessage ? this.getLastConversationMessage() : null;
            if (last) break;
            await this.delay(350);
            waited += 350;
          }
          await this.delay(700);
          while (this.processingMessage && waited < 9000) {
            await this.delay(400);
            waited += 400;
          }
          const chatInfo = this.getCurrentChatInfo ? this.getCurrentChatInfo() : { hrKey: "" };
          const hrKey = chatInfo.hrKey || `followup-${best.record.id}`;
          const sent = await this.tryAutoFollowUp(hrKey, best.record);
          if (sent) {
            processed += 1;
            await this.delay(1000 + Math.floor(Math.random() * 700));
          } else {
            await this.delay(700);
          }
        }
        if (processed > 0) this.log(`自动跟进：本轮已处理 ${processed} 个会话`);
      } catch (error) {
        this.log(`自动跟进批量处理出错：${(error && error.message) || error}`);
      } finally {
        this._followUpBatchRunning = false;
      }
    },

    cleanMessage(message) {
      if (!message) return "";

      let clean = message.replace(/<[^>]*>/g, "");
      clean = clean
        .trim()
        .replace(/\s+/g, " ")
        .replace(/[\u200B-\u200D\uFEFF]/g, "");
      return clean;
    },

    getLatestChatLi() {
      const selectors = [
        'ul[role="group"] li[role="listitem"][class]:has(.friend-content-warp)',
        ".chat-item",
        '[class*="session-item"]',
        '[class*="conversation-item"]',
        '[class*="chat-item"]',
        '[class*="session-list"] li',
        '[class*="chat-list"] li',
      ];
      for (const sel of selectors) {
        try {
          const el = document.querySelector(sel);
          if (el) return el;
        } catch (e) {
          // 忽略不支持的 :has 选择器
        }
      }
      return null;
    },

    getPositionName() {
      try {
        const positionNameElement =
          Core.getCachedElement(".position-name", true) ||
          Core.getCachedElement(".job-name", true) ||
          Core.getCachedElement(
            '[class*="position-content"] .left-content .position-name',
            true
          ) ||
          document.querySelector(".position-name") ||
          document.querySelector(".job-name") ||
          document.querySelector(
            ".summary-planes__title span, .summary-planes__title, [class*='job-title'], [class*='position-name'], [class*='position-title'], [class*='job-name']"
          );

        if (positionNameElement) {
          return positionNameElement.textContent.trim();
        } else {
          // Silent failure is better here as we might check multiple times
          return "";
        }
      } catch (e) {
        Core.log(`获取岗位名称出错: ${e.message}`);
        return "";
      }
    },

    async aiReply(message, meta = {}) {
      if (!state.isRunning) return false;
      try {
        if (!state.activation.isActivated) {
          this.log("AI 回复为 VIP 功能，请先激活");
          return false;
        }

        if (!settings.autoReply) {
          return false;
        }

        const lastMessage = message || (await this.getLastFriendMessageText());
        if (!lastMessage) return false;

        const chatInfo = this.getCurrentChatInfo();
        const jobTitle = meta.jobTitle || this.getPositionName() || "";
        const company = meta.company || chatInfo.company || "";
        const hrName = meta.hrName || chatInfo.hrName || "";
        const hrKey = meta.hrKey || this.currentMonitoredHR || chatInfo.hrKey || "";

        if (hrKey && ApplicationStore.isConversationEnded(hrKey)) {
          this.log("该对话已结束（HR 已拒绝/已婉拒），跳过回复");
          return false;
        }
        if (hrKey && TakeoverManager.isTakenOver(hrKey)) {
          this.log("该会话已由人工接管，跳过 AI 自动回复");
          return false;
        }

        const today = new Date().toISOString().split("T")[0];
        if (state.ai.lastAiDate !== today) {
          state.ai.replyCount = 0;
          state.ai.lastAiDate = today;
          StatePersistence.saveState();
        }

        const config = AIService.getConfig();
        if (!config.baseUrl || !config.apiKey || !config.model) {
          this.log(
            "AI 接口未配置完整，请在设置中心填写 API 地址、API Key 和模型名称"
          );
          return false;
        }

        this.log(`AI 正在思考（${config.model}）...`);
        const judgment = await this.requestAiJudgment(lastMessage, {
          jobTitle,
          company,
          hrKey,
        });
        this.lastAIJudgment = judgment;

        const statusText =
          judgment.status === "hr_rejected"
            ? "HR 已拒绝"
            : judgment.status === "decline"
            ? "婉拒"
            : "继续沟通";
        const flags = [];
        if (judgment.inviteInterview) flags.push("约面试");
        if (judgment.sendResume) flags.push("发简历");
        this.log(
          `AI 判断：${statusText}${flags.length ? " · " + flags.join(" / ") : ""}${
            judgment.reason ? `（${judgment.reason}）` : ""
          }`
        );

        ApplicationStore.applyJudgment({
          company,
          hrKey,
          hrName,
          jobTitle,
          judgment,
          message: lastMessage,
        });

        // 拒绝 / 婉拒：只记录不回复，并结束该对话
        if (judgment.status === "hr_rejected" || judgment.status === "decline") {
          const label = judgment.status === "hr_rejected" ? "HR 已拒绝" : "婉拒";
          ApplicationStore.markConversationEnded(
            hrKey,
            judgment.status,
            judgment.reason || ""
          );
          this.log(
            `AI 判断为「${label}」，仅记录不回复，已结束该对话${
              judgment.reason ? "：" + judgment.reason : ""
            }`
          );
          return true;
        }

        // AI 判断 HR 有约面试意向：关键消息提醒，并按设置自动转人工接管
        if (judgment.inviteInterview) {
          const alertWho = [hrName || "HR", company].filter(Boolean).join(" · ");
          this.log("关键消息提醒：AI 判断 HR 有约面试意向");
          NotifyCenter.notify(
            "关键消息 · 约面试意向",
            `${alertWho}：${String(lastMessage || "").slice(0, 60)}`,
            {
              level: "high",
              type: "info",
              tag: `key-${hrKey || "hr"}`,
              sound: true,
            }
          );
          if (isVipActive() && settings.autoTakeoverOnKeyMessage !== false && hrKey) {
            TakeoverManager.noteKeyMessage(hrKey, {
              company,
              hrName,
              hrKey,
              jobTitle,
              reason: "AI 判断约面试",
              message: lastMessage || "",
              source: "ai",
            });
            this.log(
              "已自动转人工接管并暂停自动回复，请人工确认面试时间并回复 HR"
            );
            updateTakeoverUI();
            updateRunStatus();
            return true;
          }
        }

        // AI 判断需要发送简历：智能匹配岗位并发送附件简历
        if (judgment.sendResume) {
          if (hrKey && !state.hrInteractions.sentResumeHRs.has(hrKey)) {
            this.log("AI 判断需要发送简历，正在智能匹配岗位并发送附件简历...");
            const sentResume = await HRInteractionManager.sendResume(hrKey);
            if (sentResume) {
              state.hrInteractions.sentResumeHRs.add(hrKey);
              StatePersistence.saveState();
              ApplicationStore.markResumeSent({
                company,
                hrKey,
                hrName,
                jobTitle,
              });
              this.log("AI 已发送附件简历");
              await this.delay(CONFIG.DELAYS.MEDIUM_SHORT);
            } else {
              this.log(
                "AI 判断需要发送简历，但发送失败（可能对方未回复或暂无可发简历）"
              );
            }
          } else if (hrKey) {
            this.log("该对话已发送过简历，跳过重复发送");
          }
        }

        const aiReplyText = AIService.cleanReply(judgment.reply);
        if (!aiReplyText) {
          this.log("AI 未生成可发送的回复内容");
          return false;
        }

        // 拟人化：根据回复长度模拟“阅读 + 打字思考”的等待时间
        if (settings.humanizeMode !== false) {
          const thinkMs = Math.min(
            5000,
            Math.round(
              700 +
                Math.min(2600, aiReplyText.length * 55) +
                Math.random() * 700
            )
          );
          await this.delay(thinkMs);
        }

        const sent = await HRInteractionManager.sendCustomReply(aiReplyText);
        if (!sent) {
          this.log("AI 回复发送失败");
          return false;
        }

        state.ai.replyCount++;
        StatePersistence.saveState();
        this.log(
          `AI 回复${judgment.inviteInterview ? "（AI 判断：HR 有约面试意向）" : ""}: ${aiReplyText.slice(0, 80)}${
            aiReplyText.length > 80 ? "..." : ""
          }`
        );
        return true;
      } catch (error) {
        ErrorHandler.handle(error, "Core.aiReply");
        this.log(`AI 回复失败: ${error.message}`);
        return false;
      }
    },

    async requestAiJudgment(message, meta = {}) {
      const history = AIService.getConversationHistory();
      const judgment = await AIService.judgeReply({
        message,
        history,
        jobTitle: meta.jobTitle || this.getPositionName() || "",
        company: meta.company || "",
      });
      return judgment;
    },

    async requestAi(message) {
      const judgment = await this.requestAiJudgment(message, {
        jobTitle: this.getPositionName(),
        company: this.getCurrentChatInfo().company,
      });
      return judgment.reply || "";
    },

    async getLastFriendMessageText() {
      try {
        const nodes = this.getChatMessageNodes();
        for (let i = nodes.length - 1; i >= 0; i--) {
          const el = nodes[i];
          if (!zlIsFriendMessage(el)) continue;
          const text = AIService.extractMessageText(el);
          if (text) return text;
        }
        return null;
      } catch (error) {
        ErrorHandler.handle(error, "Core.getLastFriendMessageText");
        this.log(`获取消息出错: ${error.message}`);
        return null;
      }
    },

    async interruptibleDelay(ms) {
      const end = Date.now() + Math.max(0, Number(ms) || 0);
      while (state.isRunning && Date.now() < end) {
        await new Promise((resolve) =>
          setTimeout(resolve, Math.min(500, Math.max(50, end - Date.now())))
        );
      }
    },

    async humanizePacing(context = "default") {
      if (settings.humanizeMode === false) return;
      if (!this.humanizeState) {
        this.humanizeState = { actions: 0, nextRest: 6 };
      }
      this.humanizeState.actions++;
      const threshold =
        context === "chat"
          ? 12
          : Math.max(4, Number(this.humanizeState.nextRest) || 6);
      if (this.humanizeState.actions < threshold) return;
      const seconds =
        context === "chat"
          ? 6 + Math.floor(Math.random() * 10)
          : 15 + Math.floor(Math.random() * 26);
      this.humanizeState.actions = 0;
      this.humanizeState.nextRest = 6 + Math.floor(Math.random() * 6);
      this.log(`拟人化节奏：随机休息 ${seconds} 秒...`);
      await this.interruptibleDelay(seconds * 1000);
    },

    async simulateClick(element) {
      if (!element) return;

      const rect = element.getBoundingClientRect();
      const humanize = settings.humanizeMode !== false;
      let x = rect.left + rect.width / 2;
      let y = rect.top + rect.height / 2;

      if (humanize) {
        // 点击位置在元素内部随机偏移，避免每次精准点在正中心
        x = rect.left + rect.width * (0.3 + Math.random() * 0.4);
        y = rect.top + rect.height * (0.3 + Math.random() * 0.4);
        const startX =
          this._humanMousePos?.x ??
          x + (Math.random() - 0.5) * Math.max(160, rect.width * 2);
        const startY =
          this._humanMousePos?.y ??
          y + (Math.random() - 0.5) * Math.max(120, rect.height * 2);
        const controlX =
          (startX + x) / 2 + (Math.random() - 0.5) * 70;
        const controlY =
          (startY + y) / 2 + (Math.random() - 0.5) * 50;
        const steps = 5 + Math.floor(Math.random() * 6);

        for (let i = 1; i <= steps; i++) {
          const t = i / steps;
          const ease =
            t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
          const cx =
            (1 - ease) * (1 - ease) * startX +
            2 * (1 - ease) * ease * controlX +
            ease * ease * x;
          const cy =
            (1 - ease) * (1 - ease) * startY +
            2 * (1 - ease) * ease * controlY +
            ease * ease * y;
          document.dispatchEvent(
            new MouseEvent("mousemove", {
              bubbles: true,
              cancelable: true,
              view: document.defaultView,
              clientX: cx,
              clientY: cy,
            })
          );
          await new Promise((resolve) =>
            setTimeout(resolve, 8 + Math.floor(Math.random() * 16))
          );
        }
        this._humanMousePos = { x, y };
      }

      const dispatchMouseEvent = (type, options = {}) => {
        const event = new MouseEvent(type, {
          bubbles: true,
          cancelable: true,
          view: document.defaultView,
          clientX: x,
          clientY: y,
          ...options,
        });
        element.dispatchEvent(event);
      };

      if (!humanize) {
        dispatchMouseEvent("mouseover");
        await this.delay(CONFIG.DELAYS.SHORT);
        dispatchMouseEvent("mousemove");
        await this.delay(CONFIG.DELAYS.SHORT);
        dispatchMouseEvent("mousedown", { button: 0 });
        await this.delay(CONFIG.DELAYS.SHORT);
        dispatchMouseEvent("mouseup", { button: 0 });
        await this.delay(CONFIG.DELAYS.SHORT);
        dispatchMouseEvent("click", { button: 0 });
        return;
      }

      dispatchMouseEvent("mouseover");
      dispatchMouseEvent("mouseenter");
      await new Promise((resolve) =>
        setTimeout(resolve, 35 + Math.floor(Math.random() * 85))
      );
      dispatchMouseEvent("mousemove");
      await new Promise((resolve) =>
        setTimeout(resolve, 15 + Math.floor(Math.random() * 45))
      );
      dispatchMouseEvent("mousedown", { button: 0, buttons: 1 });
      await new Promise((resolve) =>
        setTimeout(resolve, 45 + Math.floor(Math.random() * 85))
      );
      dispatchMouseEvent("mouseup", { button: 0 });
      await new Promise((resolve) =>
        setTimeout(resolve, 12 + Math.floor(Math.random() * 35))
      );
      dispatchMouseEvent("click", { button: 0, detail: 1 });
    },

    async waitForElement(selectorOrFunction, timeout = 5000) {
      return new Promise((resolve) => {
        let element;
        if (typeof selectorOrFunction === "function")
          element = selectorOrFunction();
        else element = document.querySelector(selectorOrFunction);

        if (element) return resolve(element);

        const timeoutId = setTimeout(() => {
          observer.disconnect();
          resolve(null);
        }, timeout);
        const observer = new MutationObserver(() => {
          if (typeof selectorOrFunction === "function")
            element = selectorOrFunction();
          else element = document.querySelector(selectorOrFunction);
          if (element) {
            clearTimeout(timeoutId);
            observer.disconnect();
            resolve(element);
          }
        });
        observer.observe(document.body, { childList: true, subtree: true });
      });
    },

    getContextMultiplier(context) {
      const multipliers = {
        dict_load: 1.0,
        click: 0.8,
        selection: 0.8,
        default: 1.0,
      };
      return multipliers[context] || multipliers["default"];
    },

    async smartDelay(baseTime, context = "default") {
      const multiplier = this.getContextMultiplier(context);
      const adjustedTime = baseTime * multiplier;
      return this.delay(adjustedTime);
    },

    async delay(ms) {
      let waitMs = Math.max(0, Number(ms) || 0);
      // 拟人化：中长等待加入随机抖动，避免固定节拍
      if (
        typeof settings !== "undefined" &&
        settings &&
        settings.humanizeMode !== false &&
        waitMs >= 250
      ) {
        waitMs = Math.round(waitMs + Math.random() * waitMs * 0.25);
      }
      return new Promise((resolve) => setTimeout(resolve, waitMs));
    },

    getRandomDelayMs() {
      if (!settings.randomDelayEnabled) return 0;
      let min = Number(settings.randomDelayMin) || 0;
      let max = Number(settings.randomDelayMax) || 0;
      if (min > max) {
        [min, max] = [max, min];
      }
      if (max <= 0) return 0;
      const seconds = min + Math.random() * (max - min);
      return Math.max(0, Math.round(seconds * 1000));
    },

    async randomDelay() {
      const ms = this.getRandomDelayMs();
      if (ms <= 0) return;
      this.log(`随机等待 ${(ms / 1000).toFixed(1)} 秒...`);
      await this.delay(ms);
    },

    async handleGreetSettingsPage() {
      try {
        localStorage.setItem(STORAGE.VISITED_GREET_SET, "true");

        await this.delay(1000);

        const titleElement = document.querySelector("h3.title-wrap");

        if (titleElement) {
          titleElement.textContent = "请务必打开 打招呼语功能";
          titleElement.style.color = "red";
          titleElement.style.fontWeight = "bold";
          titleElement.style.fontSize = "18px";
        }

        const possibleSelectors = [
          "h4 .ui-switch",
          ".ui-switch",
          "span.ui-switch",
          "[class*='ui-switch']"
        ];

        let switchElement = null;
        for (const selector of possibleSelectors) {
          switchElement = document.querySelector(selector);
          if (switchElement) {
            break;
          }
        }

        if (switchElement) {
          const isChecked = switchElement.classList.contains("ui-switch-checked");
          if (!isChecked) {
            await this.simulateClick(switchElement);
            await this.delay(800);

            const newSwitchElement = document.querySelector(possibleSelectors.find(s => document.querySelector(s)));
            if (newSwitchElement && newSwitchElement.classList.contains("ui-switch-checked")) {
              UI.notify("招呼语功能已启用", "success");
            } else {
              await this.simulateClick(switchElement);
              await this.delay(500);

              const finalSwitchElement = document.querySelector(possibleSelectors.find(s => document.querySelector(s)));
              if (finalSwitchElement && finalSwitchElement.classList.contains("ui-switch-checked")) {
                UI.notify("招呼语功能已启用", "success");
              } else {
                UI.notify("请手动启用招呼语功能", "warning");
              }
            }
          } else {
            UI.notify("招呼语功能已启用", "success");
          }
        } else {
          const allSwitches = document.querySelectorAll("[class*='switch']");
          allSwitches.forEach((el, index) => {
            this.log(`开关 ${index + 1}: ${el.className}, 文本: ${el.textContent?.trim()}`);
          });
        }
      } catch (error) {
        ErrorHandler.handle(error, 'Core.handleGreetSettingsPage');
      }
    },

    extractTwoCharKeywords(text) {
      const keywords = [];
      const cleanedText = text.replace(/[\s,，.。:：;；""''\[\]\(\)\{\}]/g, "");

      for (let i = 0; i < cleanedText.length - 1; i++) {
        keywords.push(cleanedText.substring(i, i + 2));
      }

      return keywords;
    },

    resetCycle() {
      toggleProcess();
      this.log("所有岗位沟通完成，恭喜您即将找到理想工作！");
      state.currentIndex = 0;
    },

    log(message) {
      const logEntry = `[${new Date().toLocaleTimeString()}] ${message}`;
      const logPanel = document.querySelector("#pro-log");
      if (logPanel) {
        if (state.comments.isCommentMode && !state.isRunning) {
          return;
        }

        logPanel.classList.remove("is-comments");

        const logItem = document.createElement("div");
        logItem.className = "log-item";

        if (/^(投递成功|成功)/.test(message)) {
          logItem.classList.add("is-success");
        } else if (/^(投递失败|失败)/.test(message)) {
          logItem.classList.add("is-error");
        } else if (/^(跳过|不符合)/.test(message)) {
          logItem.classList.add("is-skip");
        } else if (/^正在投递/.test(message)) {
          logItem.classList.add("is-active");
        }

        logItem.dataset.rawText = logEntry;
        logItem.textContent = logEntry;
        logPanel.appendChild(logItem);

        while (
          logPanel.childElementCount > 300 &&
          logPanel.firstElementChild &&
          logPanel.firstElementChild.tagName !== "STYLE"
        ) {
          logPanel.firstElementChild.remove();
        }

        if (
          elements.logSearchInput &&
          elements.logSearchInput.value.trim() &&
          typeof UI !== "undefined" &&
          UI.applyLogSearchFilter
        ) {
          UI.applyLogSearchFilter(elements.logSearchInput.value);
        }
        logPanel.scrollTop = logPanel.scrollHeight;
      }
    },

    async getCurrentCompanyName() {
      try {
        let companyName = "";
        let retries = 0;
        const maxRetries = 10;

        while (retries < maxRetries && !companyName) {
          const bossInfoAttr = document.querySelector(".boss-info-attr");
          if (bossInfoAttr) {
            const text = bossInfoAttr.textContent.trim();
            if (text) {
              const parts = text.split("·");
              if (parts.length >= 1) {
                companyName = parts[0].trim();
                if (companyName) {
                  return companyName;
                }
              }
            }
          }

          retries++;
          if (retries < maxRetries) {
            await this.delay(200);
          }
        }

        return companyName;
      } catch (error) {
        console.log(`获取公司名失败: ${error.message}`);
        return "";
      }
    },

    async fetchCompanyComments(companyName, page = 1, size = 10) {
      return new Promise((resolve, reject) => {
        if (!companyName) {
          resolve({ success: false, data: null, message: "公司名不能为空" });
          return;
        }

        const apiUrl = `${CONFIG.API.BASE_URL}/public/boss-reviews?company_name=${encodeURIComponent(companyName)}&page=${page}&size=${size}`;

        GM_xmlhttpRequest({
          method: "GET",
          url: apiUrl,
          headers: {
            "Content-Type": "application/json",
          },
          timeout: 10000,
          onload: (response) => {
            try {
              const data = JSON.parse(response.responseText);
              if (data.code === 200) {
                resolve({ success: true, data: data.data, message: data.message });
              } else {
                resolve({ success: false, data: null, message: data.message || "获取评论失败" });
              }
            } catch (error) {
              console.log(`解析评论数据失败: ${error.message}`);
              resolve({ success: false, data: null, message: "响应解析失败" });
            }
          },
          onerror: (error) => {
            console.log(`获取评论失败: ${error.message}`);
            resolve({ success: false, data: null, message: "网络请求失败" });
          },
          ontimeout: () => {
            console.log("获取评论超时");
            resolve({ success: false, data: null, message: "请求超时" });
          },
        });
      });
    },

    async submitCompanyComment(companyName, comment) {
      return new Promise((resolve, reject) => {
        if (!companyName || !comment) {
          resolve({ success: false, message: "公司名和评论不能为空" });
          return;
        }

        const cardKey = localStorage.getItem("cardKey");
        if (!cardKey) {
          resolve({ success: false, message: "激活异常，请先激活" });
          return;
        }

        const apiUrl = `${CONFIG.API.BASE_URL}/public/boss-reviews`;

        GM_xmlhttpRequest({
          method: "POST",
          url: apiUrl,
          headers: {
            "Content-Type": "application/json",
          },
          data: JSON.stringify({
            card_key: cardKey,
            company_name: companyName,
            content: comment,
          }),
          timeout: 10000,
          onload: (response) => {
            try {
              const data = JSON.parse(response.responseText);
              if (data.code === 200) {
                resolve({ success: true, message: data.message || "评论发布成功" });
              } else {
                resolve({ success: false, message: data.message || "评论发布失败" });
              }
            } catch (error) {
              resolve({ success: false, message: "响应解析失败" });
            }
          },
          onerror: (error) => {
            resolve({ success: false, message: "网络请求失败" });
          },
          ontimeout: () => {
            resolve({ success: false, message: "请求超时" });
          },
        });
      });
    },

    displayActivationPrompt(companyName) {
      const logPanel = document.querySelector("#pro-log");
      if (!logPanel) return;

      logPanel.innerHTML = "";
      logPanel.classList.add("is-comments");

      const wrapper = document.createElement("div");
      wrapper.className = "bhp-comment-empty";

      const icon = document.createElement("div");
      icon.className = "bhp-comment-empty-icon";
      icon.innerHTML =
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="10" width="16" height="11" rx="2.5"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/><circle cx="12" cy="15.5" r="1.2" fill="currentColor" stroke="none"/></svg>';

      const title = document.createElement("div");
      title.className = "bhp-comment-empty-title";
      title.textContent = "激活 VIP 查看公司评论";

      const desc = document.createElement("div");
      desc.className = "bhp-comment-empty-desc";
      desc.textContent = companyName
        ? `查看求职者如何评价「${companyName}」，投递前先避坑`
        : "查看求职者们给公司的真实评论，投递前先避坑";

      const activateBtn = document.createElement("button");
      activateBtn.type = "button";
      activateBtn.className = "bhp-btn bhp-btn-primary bhp-btn-sm";
      activateBtn.textContent = "立即激活";
      activateBtn.addEventListener("click", () => showActivationDialog());

      wrapper.append(icon, title, desc, activateBtn);
      logPanel.appendChild(wrapper);
    },

    formatTime(timeStr) {
      if (!timeStr) return "";

      try {
        const date = new Date(timeStr);

        if (isNaN(date.getTime())) {
          return timeStr;
        }

        const year = date.getFullYear();
        const month = String(date.getMonth() + 1).padStart(2, "0");
        const day = String(date.getDate()).padStart(2, "0");
        const hours = String(date.getHours()).padStart(2, "0");
        const minutes = String(date.getMinutes()).padStart(2, "0");

        return `${year}-${month}-${day} ${hours}:${minutes}`;
      } catch (error) {
        return timeStr;
      }
    },

    formatCardKey(cardKey) {
      if (!cardKey || cardKey === "匿名用户") {
        return "匿名用户";
      }

      if (cardKey.length <= 6) {
        return cardKey;
      }

      const first3 = cardKey.substring(0, 3);
      const last3 = cardKey.substring(cardKey.length - 3);
      return `${first3}***${last3}`;
    },

    displayComments(comments, companyName) {
      const logPanel = document.querySelector("#pro-log");
      if (!logPanel) return;

      logPanel.innerHTML = "";
      logPanel.classList.add("is-comments");

      const contentContainer = document.createElement("div");
      contentContainer.className = "comment-content-container bhp-comments";

      if (!companyName) {
        const empty = document.createElement("div");
        empty.className = "bhp-comments-empty";
        empty.textContent = "暂未识别到公司信息，点击左侧岗位卡片后再试";
        contentContainer.appendChild(empty);
        logPanel.appendChild(contentContainer);
        return;
      }

      const headerItem = document.createElement("div");
      headerItem.className = "comment-header bhp-comments-company";
      headerItem.textContent = companyName;
      contentContainer.appendChild(headerItem);

      if (!comments || comments.length === 0) {
        const empty = document.createElement("div");
        empty.className = "bhp-comments-empty";
        empty.textContent = "这家公司还没有评论，来写下第一条真实评价吧";
        contentContainer.appendChild(empty);
      } else {
        comments.forEach((comment) => {
          const commentCard = document.createElement("div");
          commentCard.className = "comment-item bhp-comment-card";

          const contentDiv = document.createElement("div");
          contentDiv.className = "bhp-comment-text";
          contentDiv.textContent =
            comment.content || comment.comment || comment;

          const metaDiv = document.createElement("div");
          metaDiv.className = "bhp-comment-meta";

          const who = document.createElement("span");
          who.className = "who";

          const cardKey = comment.cardKey || "匿名用户";
          const formattedCardKey = this.formatCardKey(cardKey);

          const avatar = document.createElement("span");
          avatar.className = "avatar";
          avatar.textContent = String(formattedCardKey)
            .slice(0, 1)
            .toUpperCase();

          const whoText = document.createElement("span");
          whoText.textContent = formattedCardKey;
          who.append(avatar, whoText);

          const time = document.createElement("span");
          const timeText =
            comment.createdAt || comment.time || new Date().toLocaleString();
          time.textContent = this.formatTime(timeText);

          metaDiv.append(who, time);
          commentCard.append(contentDiv, metaDiv);
          contentContainer.appendChild(commentCard);
        });
      }

      logPanel.appendChild(contentContainer);

      const form = document.createElement("div");
      form.className = "comment-input-container bhp-comment-form";

      const input = document.createElement("input");
      input.type = "text";
      input.id = "comment-input";
      input.className = "bhp-comment-input";
      input.placeholder = "想对这家公司说点什么？";
      input.maxLength = 500;

      const submitBtn = document.createElement("button");
      submitBtn.type = "button";
      submitBtn.className = "bhp-comment-submit";
      submitBtn.textContent = "发送";

      submitBtn.addEventListener("click", async () => {
        const commentText = input.value.trim();
        if (!commentText) {
          showNotification("请输入评论内容", "error");
          input.focus();
          return;
        }

        submitBtn.disabled = true;
        submitBtn.textContent = "提交中...";

        const result = await this.submitCompanyComment(
          companyName,
          commentText
        );

        if (result.success) {
          showNotification("评论发布成功");
          input.value = "";
          await this.loadAndDisplayComments();
        } else {
          showNotification(result.message || "评论提交失败", "error");
        }

        submitBtn.disabled = false;
        submitBtn.textContent = "发送";
      });

      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") submitBtn.click();
      });

      form.append(input, submitBtn);
      logPanel.appendChild(form);

      contentContainer.scrollTop = contentContainer.scrollHeight;
    },

    async loadAndDisplayComments() {
      if (state.isRunning) return;

      const companyName = await this.getCurrentCompanyName();
      if (state.isRunning) return;

      state.comments.currentCompanyName = companyName;
      state.comments.isCommentMode = true;

      if (state.comments.isLoading) return;

      state.comments.isLoading = true;
      const logPanel = document.querySelector("#pro-log");
      if (logPanel) {
        logPanel.classList.add("is-comments");
        logPanel.innerHTML =
          '<div class="bhp-comments-loading">加载评论中...</div>';
      }

      if (!state.activation.isActivated) {
        state.comments.isLoading = false;
        this.displayActivationPrompt(companyName);
        return;
      }

      const result = await this.fetchCompanyComments(companyName);
      state.comments.isLoading = false;

      const comments = result.success && result.data ? result.data.records : [];
      state.comments.commentsList = comments;

      this.displayComments(comments, companyName);
    },
  };

  function toggleProcess() {
    if (state.isRunning) {
      state.isRunning = false;
      state.currentIndex = 0;
      if (TaskQueue.isManaged()) TaskQueue.syncStats();
      updateRunControlButton();
      updateDailyApplyDisplay();
      updateRunStatus();
      // 停止后保留实时动态日志与断点进度，后续可点击「继续海投」接着投
      return;
    }

    if (typeof ForceGate !== "undefined" && ForceGate.started && ForceGate.isBlocked()) {
      ForceGate.showBlocking(ForceGate.reason);
      return;
    }

    ActivationManager.refreshActivation();

    const pause = state.riskPause;
    if (pause && pause.level === "daily_limit") {
      showNotification("今日沟通已达上限，请明天再试", "error");
      updateRunStatus();
      return;
    }
    if (pause && pause.requiresManual) {
      const challenge = RiskControl.detectChallenge();
      if (challenge) {
        Core.log("仍检测到安全验证/验证码，请先人工完成验证后再点击继续");
        showNotification("仍检测到安全验证，请完成验证后再继续", "error");
        updateRunStatus();
        return;
      }
      Core.log("已完成人工验证，解除暂停并继续任务");
      RiskControl.clearPause();
    } else {
      const challenge = RiskControl.detectChallenge();
      if (challenge) {
        state.riskPending = "captcha";
        RiskControl.handleNotice(
          challenge.text || "请完成安全验证",
          "challenge"
        );
        return;
      }
      if (pause) RiskControl.clearPause();
    }

    if (isDailyApplyLimitReached()) {
      state.comments.isCommentMode = false;
      const logPanel = document.querySelector("#pro-log");
      if (logPanel) {
        logPanel.classList.remove("is-comments");
        logPanel.innerHTML = "";
      }
      if (elements.logSearchInput) elements.logSearchInput.value = "";
      Core.log(
        `今日投递已达上限（${getDailyApplyCount()}/${getDailyApplyLimit()}），请明天再试或调整上限`
      );
      updateDailyApplyDisplay();
      if (typeof showNotification === "function") {
        showNotification("今日投递已达上限，请明天再试或调整上限", "error");
      }
      return;
    }

    if (settings.desktopNotify !== false) {
      NotifyCenter.requestPermission();
    }

    state.isRunning = true;
    state.comments.isCommentMode = false;
    state.limitReached = false;
    state.riskPending = "";
    state.activeHoursLogged = false;
    state.scheduleLogged = false;
    state.scheduleWaitKey = "";
    state.autoShutdownTriggered = false;
    state.jobList = [];
    Core.humanizeState = {
      actions: 0,
      nextRest: 6 + Math.floor(Math.random() * 6),
    };

    const vipActive = isVipActive();
    state.includeKeywords = splitKeywords(elements.includeInput?.value);
    if (vipActive) {
      state.excludeKeywords = splitKeywords(elements.excludeInput?.value);
      state.detailExcludeKeywords = splitKeywords(
        elements.detailExcludeInput?.value
      );
      state.companyIncludeKeywords = splitKeywords(
        elements.companyIncludeInput?.value
      );
      state.companyExcludeKeywords = splitKeywords(
        elements.companyExcludeInput?.value
      );
      state.tagIncludeKeywords = splitKeywords(elements.tagIncludeInput?.value);
      state.tagExcludeKeywords = splitKeywords(elements.tagExcludeInput?.value);
      state.locationKeywords = splitKeywords(elements.locationInput?.value);
      state.locationOrderEnabled = elements.locationOrderInput
        ? !!elements.locationOrderInput.checked
        : state.locationOrderEnabled !== false;
      state.resumeEnabled = elements.resumeEnabledInput
        ? !!elements.resumeEnabledInput.checked
        : state.resumeEnabled !== false;
      state.onlineFirst = elements.onlineFirstInput
        ? !!elements.onlineFirstInput.checked
        : state.onlineFirst !== false;
      state.matchSortEnabled = elements.matchSortInput
        ? !!elements.matchSortInput.checked
        : state.matchSortEnabled !== false;
      state.salaryMin = parseSalaryInput(elements.salaryMinInput?.value);
      state.salaryMax = parseSalaryInput(elements.salaryMaxInput?.value);

      if (
        state.salaryMin != null &&
        state.salaryMax != null &&
        state.salaryMin > state.salaryMax
      ) {
        [state.salaryMin, state.salaryMax] = [
          state.salaryMax,
          state.salaryMin,
        ];
      }
    } else {
      state.excludeKeywords = [];
      state.detailExcludeKeywords = [];
      state.companyIncludeKeywords = [];
      state.companyExcludeKeywords = [];
      state.tagIncludeKeywords = [];
      state.tagExcludeKeywords = [];
      state.locationKeywords = [];
      state.locationOrderEnabled = false;
      state.resumeEnabled = false;
      state.onlineFirst = false;
      state.matchSortEnabled = false;
      state.salaryMin = null;
      state.salaryMax = null;
    }

    saveFilterPreferences();

    const resumeInfo = TaskQueue.prepare({
      resumeEnabled: state.resumeEnabled !== false,
    });
    if (resumeInfo.resumed) {
      state.stats = Object.assign(
        TaskQueue.emptyStats(),
        resumeInfo.snapshot?.stats || {}
      );
    } else {
      resetRunStats();
    }
    updateRunControlButton();
    updateDailyApplyDisplay();
    renderQueuePanel();

    const logPanel = document.querySelector("#pro-log");
    if (!resumeInfo.resumed) {
      if (logPanel) {
        logPanel.classList.remove("is-comments");
        logPanel.innerHTML = "";
      }
      if (elements.logSearchInput) elements.logSearchInput.value = "";
    } else if (logPanel) {
      logPanel.classList.remove("is-comments");
    }

    const startTime = new Date();
    const salaryLog =
      state.salaryMin != null || state.salaryMax != null
        ? `${state.salaryMin != null ? state.salaryMin : 0}K - ${
            state.salaryMax != null ? state.salaryMax : "不限"
          }K`
        : "不限";

    Core.log(`开始自动海投，时间：${startTime.toLocaleTimeString()}`);
    try {
      const followUpSummary = FollowUpManager.formatDueSummary();
      if (followUpSummary) Core.log(followUpSummary);
    } catch (e) {
      // ignore
    }
    if (resumeInfo.resumed) {
      const taskLabel = resumeInfo.task
        ? `「${resumeInfo.task.name}」`
        : "已保存任务";
      const handledCount = resumeInfo.task?.handled
        ? Object.keys(resumeInfo.task.handled).length
        : 0;
      Core.log(
        `断点续投：已恢复当前任务${taskLabel}，累计成功 ${state.stats.success}，跳过 ${state.stats.skipped}，失败 ${state.stats.failed}，已处理岗位 ${handledCount} 个`
      );
      if (resumeInfo.waitingCity) {
        Core.log(
          `等待切换城市：请将页面城市切换为「${resumeInfo.waitingCity}」后继续`
        );
      }
    }
    Core.log(
      `筛选条件：包含【${
        state.includeKeywords.join("、") || "不限"
      }】，排除【${state.excludeKeywords.join("、") || "不限"}】，地区【${
        state.locationKeywords.join("、") || "不限"
      }】，薪资【${salaryLog}】，详情排除【${
        state.detailExcludeKeywords.join("、") || "不限"
      }】`
    );
    Core.log(
      `公司与标签筛选：公司包含【${
        state.companyIncludeKeywords.join("、") || "不限"
      }】，公司排除【${
        state.companyExcludeKeywords.join("、") || "不限"
      }】，标签包含【${
        state.tagIncludeKeywords.join("、") || "不限"
      }】，标签排除【${state.tagExcludeKeywords.join("、") || "不限"}】`
    );

    if (TaskQueue.usesCityQueue()) {
      const names = TaskQueue.getTasks().map((task) => task.name);
      Core.log(
        `跨城市任务队列：${names.join(" → ")}${
          TaskQueue.isMultiCity() ? `（共 ${names.length} 个城市）` : ""
        }，${state.resumeEnabled !== false ? "断点续投开启" : "断点续投关闭"}`
      );
    } else if (
      state.locationKeywords.length > 0 &&
      !state.locationOrderEnabled
    ) {
      Core.log(
        `跨城市任务队列：关闭，按页面原顺序投递${
          state.resumeEnabled !== false ? "，断点续投开启" : ""
        }`
      );
    } else {
      Core.log(
        `任务队列：单页模式，${state.resumeEnabled !== false ? "断点续投开启" : "断点续投关闭"}`
      );
    }

    const dailyLimit = getDailyApplyLimit();
    const dailyLog =
      dailyLimit > 0
        ? `${getDailyApplyCount()}/${dailyLimit}`
        : "不限";
    let randomDelayLog = "关闭";
    if (settings.randomDelayEnabled) {
      let minDelay = Number(settings.randomDelayMin) || 0;
      let maxDelay = Number(settings.randomDelayMax) || 0;
      if (minDelay > maxDelay) {
        [minDelay, maxDelay] = [maxDelay, minDelay];
      }
      randomDelayLog = `${minDelay}-${maxDelay} 秒`;
    }
    Core.log(
      `今日投递：${dailyLog}，随机延迟：${randomDelayLog}，接口缓存：${APIInterceptor.getCacheSize()} 个岗位`
    );
    Core.log(
      `官方筛选：经验【${
        isVipActive() ? settings.officialExperience || "不限" : "不限"
      }】，学历【${
        isVipActive() ? settings.officialEducation || "不限" : "不限"
      }】；公司去重：${
        state.activation.isActivated && settings.dedupeCompanies
          ? "开启"
          : "关闭"
      }；拟人化节奏：${settings.humanizeMode !== false ? "开启" : "关闭"}；排序：${
        state.onlineFirst !== false ? "HR 在线优先" : "在线优先关闭"
      } / ${state.matchSortEnabled !== false ? "匹配度排序" : "匹配度排序关闭"}`
    );

    updateRunStatus();
    Core.startProcessing();
  }

  function toggleChatProcess() {
    if (state.isRunning) {
      state.isRunning = false;
      if (Core.messageObserver) {
        Core.messageObserver.disconnect();
        Core.messageObserver = null;
      }
      updateRunControlButton();
      updateRunStatus();
      const stopTime = new Date();
      Core.log(`停止智能聊天，时间：${stopTime.toLocaleTimeString()}`);
      return;
    }

    if (typeof ForceGate !== "undefined" && ForceGate.started && ForceGate.isBlocked()) {
      ForceGate.showBlocking(ForceGate.reason);
      return;
    }

    ActivationManager.refreshActivation();
    const pause = state.riskPause;
    if (pause && pause.requiresManual) {
      const challenge = RiskControl.detectChallenge();
      if (challenge) {
        Core.log("仍检测到安全验证/验证码，请先人工完成验证后再点击继续聊天");
        showNotification("仍检测到安全验证，请完成验证后再继续", "error");
        updateRunStatus();
        return;
      }
      Core.log("已完成人工验证，解除暂停并继续智能聊天");
      RiskControl.clearPause();
    } else {
      const challenge = RiskControl.detectChallenge();
      if (challenge) {
        state.riskPending = "captcha";
        RiskControl.handleNotice(
          challenge.text || "请完成安全验证",
          "challenge"
        );
        return;
      }
      if (pause) RiskControl.clearPause();
    }

    if (settings.desktopNotify !== false) {
      NotifyCenter.requestPermission();
    }
    state.isRunning = true;
    state.limitReached = false;
    state.riskPending = "";
    state.activeHoursLogged = false;
    updateRunControlButton();

    const startTime = new Date();
    Core.log(`开始智能聊天，时间：${startTime.toLocaleTimeString()}`);

    if (isVipActive() && settings.autoReply) {
      const chatConfig = AIService.getConfig();
      if (!state.activation.isActivated) {
        Core.log("提示：AI 回复为 VIP 功能，当前未激活，仅执行基础聊天流程");
      } else if (
        !chatConfig.baseUrl ||
        !chatConfig.apiKey ||
        !chatConfig.model
      ) {
        Core.log(
          "提示：AI 接口未配置完整，请在设置中心填写 API 地址、API Key 和模型名称"
        );
      }
    }

    updateRunStatus();
    Core.startProcessing();
  }

  const STORAGE = {
    LETTER: "letterLastShown",
    GUIDE: "shouldShowGuide",
    AI_COUNT: "aiReplyCount",
    AI_DATE: "lastAiDate",
    VISITED_GREET_SET: "hasVisitedGreetSet",
    UPDATE_NOTES_SEEN: "lastSeenReleaseVersion",
  };

  const letter = {
    showLetterToUser: function () {
      const overlay = document.createElement("div");
      overlay.id = "letter-overlay";
      overlay.className = "bhp-welcome-overlay";

      const card = document.createElement("div");
      card.className = "bhp-welcome";

      const hero = document.createElement("div");
      hero.className = "bhp-welcome-hero";
      hero.innerHTML = `
        <div class="bhp-welcome-logo">${UI._logoIcon()}</div>
        <div class="bhp-welcome-badge">${BRAND.author} 出品 · AI 求职工作台</div>
        <h2>欢迎使用 ${BRAND.name}</h2>
        <p>你好！我是你的 AI 求职工作台。从简历解析、岗位筛选到沟通跟进与数据复盘，把重复繁琐的事交给我，把时间留给面试和选择。</p>
      `;

      const body = document.createElement("div");
      body.className = "bhp-welcome-body";

      const grid = document.createElement("div");
      grid.className = "bhp-welcome-grid";

      const features = [
        {
          icon: "析",
          title: "简历解析",
          desc: "上传 PDF / Word / TXT 简历，AI 提炼核心技能、工作经验与教育背景，自动生成个性化开场白。",
        },
        {
          icon: "筛",
          title: "多维筛选",
          desc: "关键词、地区、薪资与智联官方经验 / 学历标签组合过滤，已投递公司自动记住不重复投。",
        },
        {
          icon: "聊",
          title: "结构化 AI 沟通",
          desc: "结合简历、岗位与最近 20 条对话生成回复，自动判断继续沟通 / 婉拒 / 拒绝 / 约面试 / 发简历。",
        },
        {
          icon: "数",
          title: "投递数据复盘",
          desc: "实时记录每次投递与 HR 反馈，投递趋势、岗位分布、地区分布可视化呈现。",
        },
      ];

      features.forEach((feature) => {
        const featureEl = document.createElement("div");
        featureEl.className = "bhp-welcome-feature";

        const icon = document.createElement("div");
        icon.className = "ico";
        icon.textContent = feature.icon;

        const heading = document.createElement("h4");
        heading.textContent = feature.title;

        const desc = document.createElement("p");
        desc.textContent = feature.desc;

        featureEl.append(icon, heading, desc);
        grid.appendChild(featureEl);
      });

      const tip = document.createElement("div");
      tip.className = "bhp-welcome-tip";
      tip.textContent =
        "使用小贴士：先点击右上角 ⚙ 进入「控制中心」，在「AI 与简历」上传简历并完成 AI 接口配置，再回到面板设置筛选条件并点击「启动海投」。聊天页开启自动回复，让投递与沟通无缝衔接。";

      body.append(grid, tip);

      const footer = document.createElement("div");
      footer.className = "bhp-welcome-footer";

      const note = document.createElement("span");
      note.className = "bhp-welcome-footer-note";
      note.textContent = `${BRAND.copyright} · 所有配置仅保存在本地浏览器`;

      const startButton = document.createElement("button");
      startButton.type = "button";
      startButton.className = "bhp-btn bhp-btn-primary";
      startButton.textContent = "开启高效求职 →";

      startButton.addEventListener("click", () => {
        const hasVisitedGreetSet = localStorage.getItem(
          STORAGE.VISITED_GREET_SET
        );

        if (!hasVisitedGreetSet) {
          localStorage.setItem(STORAGE.VISITED_GREET_SET, "true");
          // 智联招聘：无需跳转 BOSS 通知设置页
        }

        overlay.classList.add("is-closing");
        setTimeout(() => {
          if (overlay.parentNode === document.body) {
            document.body.removeChild(overlay);
          }
        }, 300);
      });

      footer.append(note, startButton);
      card.append(hero, body, footer);
      overlay.appendChild(card);
      document.body.appendChild(overlay);
    },
  };

  const RELEASE_NOTES = {
    "1.7.21": [
      "修复：已激活 VIP 后消息页面仍弹出开通 VIP 弹窗的问题",
      "修复：环境检查超时后未给出开启国外代理 / VPN 的提示，导致用户卡在环境检查的问题",
      "修复：激活弹窗底部通用卡说明仍显示仅部分平台通用的问题"
    ],
    "1.7.20": [
      "修复：VIP 激活未绑定当前登录账号，切换账号后旧激活状态仍可能继续生效的问题",
      "修复：未登录或无法识别账号时激活流程未给出明确账号提示的问题"
    ],
    "1.7.19": [
      "修复：投递招聘者状态（多选）下拉选项被下方设置项遮挡、无法完整显示和选择的问题",
      "修复：自定义下拉菜单在设置面板底部空间不足时未自动向上展开的问题",
      "修复：设置弹窗重新打开时投递招聘者状态下拉菜单未自动收起的问题"
    ],
    "1.7.18": [
      "修复：自动跟进点击发送时误点上传图片按钮、弹出系统文件选择框且消息未发出的问题",
      "新增：自动跟进支持自动查找并逐个打开待跟进会话，发送后自动切换到下一个（自动滚动会话列表）",
      "优化：自动跟进不再依赖海投运行状态，打开聊天页或「我的沟通」后即可自动处理"
    ],
    "1.7.17": [
      "调整：脚本「友情链接」弹窗移除同系列脚本的 GitHub 按钮，仅保留 Greasy Fork / ScriptCat",
      "优化：版本检测相关提示文案不再显示 GitHub 字样"
    ],
    "1.7.16": [
      "调整：检测到新版本时的「前往更新」改为打开 ScriptCat 脚本页，不再跳转 Greasy Fork"
    ],
    "1.7.15": [
      "取消：脚本更新后自动打开 GitHub README 更新日志标签页的功能",
      "保留：检测到新版本时点击「前往更新」打开 Greasy Fork 更新页完成更新"
    ],
    "1.7.14": [
      "修复：点击「立即更新」在 Chrome 152+ / 新版 Tampermonkey 下只打开 raw 源码页、无法安装的问题",
      "改进：更新按钮改为「前往更新」，打开 Greasy Fork 脚本页点击绿色更新按钮即可完成更新"
    ],
    "1.7.13": [
      "修复：设置页面进入「数据与帮助」后无法切回其他标签页的问题",
      "新增：脚本更新后首次打开招聘页面时自动打开 GitHub 更新日志标签页提示更新"
    ],
    "1.7.7": [
      "改进：与 Android 模块 JSON 备份互通新增每日开始投递时间、投递工作日字段的双向同步",
      "改进：Android 模块同步新增每日开始投递时间与投递工作日设置，与脚本保持一致"
    ],
    "1.7.6": [
      "改进：定时投递改为「每日开始投递时间」，每天到点后自动开始，支持留空不限制",
      "新增：投递工作日设置，可按周一至周日勾选或快速选择工作日 / 周末；非投递工作日自动等待",
      "改进：运行状态显示定时 / 工作日等待原因与下次自动开始时间",
      "修复：旧版一次性定时设置自动迁移为每日开始时间"
    ],
    "1.7.5": [
      "新增：定时投递，可在「高级策略」设置开始日期与时间，到点自动开始投递",
      "新增：投递完成后自动关机，支持关机倒计时与关机助手令牌配置（需在电脑上运行本机关机助手）",
      "改进：脚本更名为 AI-智联招聘海投助手，界面、帮助中心与文档同步更新",
      "改进：定时等待期间显示等待状态，不会提前滚动加载岗位列表"
    ],
    "1.7.3": [
      "新增：版本更新后首次进入页面自动显示本次更新内容",
      "修复：实习岗位日薪（￥150-200/天、150-200/天、￥180/天、日薪）无法识别与筛选",
      "修复：部分职位地区识别失败显示“未知”，补充接口字段与文本兜底",
      "改进：HR 拒绝 / 婉拒识别，投递分析新增“未回复 / 已读不回”统计",
      "修复：智联岗位列表滑到底部不加载，触底自动加载更多 / 刷新并续投"
    ],
  };

  const updateNotes = {
    shown: false,
    scheduleShow() {
      if (this.shown) return;
      const startAt = Date.now();
      const tryShow = () => {
        if (this.shown) return;
        if (document.getElementById("update-notes-overlay")) return;
        try {
          if (localStorage.getItem(STORAGE.UPDATE_NOTES_SEEN) === BRAND.version) {
            this.shown = true;
            return;
          }
          if (!RELEASE_NOTES[BRAND.version]) {
            localStorage.setItem(STORAGE.UPDATE_NOTES_SEEN, BRAND.version);
            this.shown = true;
            return;
          }
        } catch (e) {
          // 忽略存储异常
        }
        const blocking = document.querySelector(
          "#letter-overlay, .bhp-guide-overlay, #guide-tooltip"
        );
        if (blocking) {
          if (Date.now() - startAt < 10 * 60 * 1000) {
            setTimeout(tryShow, 700);
          }
          return;
        }
        this.shown = true;
        this.show();
      };
      setTimeout(tryShow, 600);
    },
    show() {
      const notes = RELEASE_NOTES[BRAND.version] || [
        "优化功能体验与稳定性，修复已知问题",
      ];
      const overlay = document.createElement("div");
      overlay.id = "update-notes-overlay";
      overlay.className = "bhp-welcome-overlay";
      overlay.style.cssText =
        "position:fixed;inset:0;z-index:2147483500;padding:20px;display:flex;align-items:center;justify-content:center;background:rgba(15,23,42,0.62);backdrop-filter:blur(6px);animation:bhp-fade-in 0.25s ease;font-family:var(--bhp-font);color:var(--bhp-text);";

      const card = document.createElement("div");
      card.className = "bhp-welcome";
      card.style.width = "min(520px, 100%)";

      const hero = document.createElement("div");
      hero.className = "bhp-welcome-hero";
      hero.style.padding = "24px 26px 20px";
      hero.innerHTML = `
        <div class="bhp-welcome-badge">版本更新 · v${BRAND.version}</div>
        <h2>更新内容</h2>
        <p>${BRAND.name} 已更新到新版本，以下是本次更新内容。</p>
      `;

      const body = document.createElement("div");
      body.className = "bhp-welcome-body";
      body.style.padding = "18px 26px 6px";

      const list = document.createElement("ul");
      list.style.cssText =
        "margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:10px;";
      notes.forEach((text) => {
        const li = document.createElement("li");
        li.style.cssText =
          "position:relative;padding:11px 13px 11px 34px;border-radius:12px;background:var(--bhp-surface-2,#f8fafc);border:1px solid var(--bhp-border,#e2e8f0);font-size:13px;line-height:1.6;color:var(--bhp-text,#0f172a);";
        const bullet = document.createElement("span");
        bullet.textContent = "✓";
        bullet.style.cssText =
          "position:absolute;left:12px;top:11px;width:16px;height:16px;line-height:16px;text-align:center;border-radius:50%;background:rgba(37,99,235,0.12);color:#2563eb;font-size:10px;font-weight:800;";
        const span = document.createElement("span");
        span.textContent = text;
        li.append(bullet, span);
        list.appendChild(li);
      });
      body.appendChild(list);

      const footer = document.createElement("div");
      footer.className = "bhp-welcome-footer";
      footer.style.justifyContent = "flex-end";
      footer.style.padding = "14px 26px 22px";

      const okBtn = document.createElement("button");
      okBtn.type = "button";
      okBtn.className = "bhp-btn bhp-btn-primary";
      okBtn.textContent = "我知道了";
      okBtn.addEventListener("click", () => {
        try {
          localStorage.setItem(STORAGE.UPDATE_NOTES_SEEN, BRAND.version);
        } catch (e) {
          // 忽略存储异常
        }
        overlay.classList.add("is-closing");
        setTimeout(() => {
          if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
        }, 280);
      });

      footer.appendChild(okBtn);
      card.append(hero, body, footer);
      overlay.appendChild(card);
      document.body.appendChild(overlay);
    },
  };

  const guide = {
    steps: [
      {
        target: "div.city-label.active",
        content:
          '投递前，先在职位页用 智联 条件<span class="highlight">筛选岗位</span>！\n\n助手会滚动收集当前列表中的岗位，\n再按你的筛选工作台逐条匹配与沟通。',

        arrowPosition: "bottom",
        defaultPosition: {
          left: "50%",
          top: "20%",
          transform: "translateX(-50%)",
        },
      },
      {
        target: 'a[ka="header-jobs"]',
        content:
          '<span class="highlight">职位页工作流程</span>：\n\n1. 扫描职位卡片并按官方标签过滤\n2. 自动跳过已投递过的公司\n3. 点击「立即沟通」发起对话\n\n全程无需手动干预，节奏由你掌控。',

        arrowPosition: "bottom",
        defaultPosition: { left: "25%", top: "80px" },
      },
      {
        target: 'a[ka="header-message"]',
        content:
          '<span class="highlight">先完善简历，再开始沟通</span>！\n\n• 在「控制中心 → AI 与简历」上传 PDF / Word / TXT 简历\n• AI 会提炼核心技能、工作经验与教育背景\n• 首次沟通可自动生成个性化开场白，HR 提到简历时智能匹配并发送附件简历',

        arrowPosition: "left",
        defaultPosition: { right: "150px", top: "100px" },
      },
      {
        target: "div.logo",
        content:
          '<span class="highlight">建议同时打开两个标签页</span>：\n\n左侧：职位页自动筛选并投递\n右侧：聊天页自动回复 HR、跟进面试\n\n也可以只在一个页面运行，按需选择即可。',

        arrowPosition: "right",
        defaultPosition: { left: "200px", top: "20px" },
      },
      {
        target: "div.logo",
        content:
          '<span class="highlight">使用提醒</span>：\n\n1. <span class="warning">智联招聘每日打招呼有上限，请合理设置每日投递上限</span>\n2. 聊天页默认优先处理最上方的最新对话\n3. 拟人化节奏默认开启，会随机停顿与休息\n4. <span class="warning">请勿设置过短延迟或长时间挂机，降低账号风险</span>',

        arrowPosition: "bottom",
        defaultPosition: { left: "50px", top: "80px" },
      },
    ],
    currentStep: 0,
    guideElement: null,
    overlay: null,
    highlightElements: [],

    showGuideToUser() {
      this.currentStep = 0;
      this.overlay = document.createElement("div");
      this.overlay.id = "guide-overlay";
      this.overlay.className = "bhp-guide-overlay";
      document.body.appendChild(this.overlay);

      this.guideElement = document.createElement("div");
      this.guideElement.id = "guide-tooltip";
      this.guideElement.className = "bhp-guide-tooltip";
      document.body.appendChild(this.guideElement);

      setTimeout(() => {
        this.overlay.style.opacity = "1";
        setTimeout(() => {
          this.showStep(0);
        }, 300);
      }, 100);
    },

    showStep(stepIndex) {
      const step = this.steps[stepIndex];
      if (!step) return;

      this.clearHighlights();
      const target = document.querySelector(step.target);
      const accent = step.highlightColor || "#2563eb";

      if (target) {
        const rect = target.getBoundingClientRect();
        const highlight = document.createElement("div");
        highlight.className = "guide-highlight";
        highlight.style.top = `${rect.top}px`;
        highlight.style.left = `${rect.left}px`;
        highlight.style.width = `${rect.width}px`;
        highlight.style.height = `${rect.height}px`;
        highlight.style.background = accent;
        highlight.style.boxShadow = `0 0 0 4px ${accent}`;
        document.body.appendChild(highlight);
        this.highlightElements.push(highlight);

        this.setGuidePositionFromTarget(step, rect);
      } else {
        console.warn("引导目标元素未找到，使用默认位置:", step.target);
        this.setGuidePositionFromDefault(step);
      }

      const isLast = stepIndex === this.steps.length - 1;
      const actionsHtml = isLast
        ? `<button type="button" id="guide-finish-btn" class="bhp-guide-btn bhp-guide-btn-primary">完成</button>`
        : `<button type="button" id="guide-skip-btn" class="bhp-guide-btn">跳过</button><button type="button" id="guide-next-btn" class="bhp-guide-btn bhp-guide-btn-primary">下一步</button>`;

      this.guideElement.innerHTML = `
        <div class="bhp-guide-head" style="background: linear-gradient(135deg, ${accent}, var(--bhp-primary-2));">
          <div class="bhp-guide-title">海投助手引导</div>
          <div class="bhp-guide-step">步骤 ${stepIndex + 1}/${this.steps.length}</div>
        </div>
        <div class="bhp-guide-body">${step.content}</div>
        <div class="bhp-guide-actions">${actionsHtml}</div>
      `;

      if (isLast) {
        document
          .getElementById("guide-finish-btn")
          .addEventListener("click", () => this.endGuide(true));
      } else {
        document
          .getElementById("guide-next-btn")
          .addEventListener("click", () => this.nextStep());
        document
          .getElementById("guide-skip-btn")
          .addEventListener("click", () => this.endGuide());
      }

      this.guideElement.style.opacity = "1";
      this.guideElement.style.transform = "translateY(0)";
    },

    setGuidePositionFromTarget(step, rect) {
      let left, top;
      const guideWidth = 334;
      const guideHeight = 250;

      switch (step.arrowPosition) {
        case "top":
          left = rect.left + rect.width / 2 - guideWidth / 2;
          top = rect.top - guideHeight - 20;
          break;
        case "bottom":
          left = rect.left + rect.width / 2 - guideWidth / 2;
          top = rect.bottom + 20;
          break;
        case "left":
          left = rect.left - guideWidth - 20;
          top = rect.top + rect.height / 2 - guideHeight / 2;
          break;
        case "right":
          left = rect.right + 20;
          top = rect.top + rect.height / 2 - guideHeight / 2;
          break;
        default:
          left = rect.right + 20;
          top = rect.top;
      }

      left = Math.max(10, Math.min(left, window.innerWidth - guideWidth - 10));
      top = Math.max(10, Math.min(top, window.innerHeight - guideHeight - 10));

      this.guideElement.style.left = `${left}px`;
      this.guideElement.style.top = `${top}px`;
      this.guideElement.style.transform = "translateY(0)";
    },

    setGuidePositionFromDefault(step) {
      const position = step.defaultPosition || {
        left: "50%",
        top: "50%",
        transform: "translate(-50%, -50%)",
      };

      Object.assign(this.guideElement.style, {
        left: position.left,
        top: position.top,
        right: position.right || "auto",
        bottom: position.bottom || "auto",
        transform: position.transform || "none",
      });
    },

    nextStep() {
      const currentStep = this.steps[this.currentStep];
      if (currentStep) {
        const target = document.querySelector(currentStep.target);
        if (target) {
          target.removeEventListener("click", this.nextStep);
        }
      }

      this.currentStep++;
      if (this.currentStep < this.steps.length) {
        this.guideElement.style.opacity = "0";
        this.guideElement.style.transform = "translateY(10px)";

        setTimeout(() => {
          this.showStep(this.currentStep);
        }, 300);
      }
    },

    clearHighlights() {
      this.highlightElements.forEach((el) => el.remove());
      this.highlightElements = [];
    },

    endGuide(isCompleted = false) {
      this.clearHighlights();

      this.guideElement.style.opacity = "0";
      this.guideElement.style.transform = "translateY(10px)";
      this.overlay.style.opacity = "0";

      setTimeout(() => {
        if (this.overlay && this.overlay.parentNode) {
          this.overlay.parentNode.removeChild(this.overlay);
        }
        if (this.guideElement && this.guideElement.parentNode) {
          this.guideElement.parentNode.removeChild(this.guideElement);
        }

        if (isCompleted && this.chatUrl) {
          window.open(this.chatUrl, "_blank");
        }
      }, 300);

      document.dispatchEvent(new Event("guideEnd"));
    },

    darkenColor(color, percent) {
      let R = parseInt(color.substring(1, 3), 16);
      let G = parseInt(color.substring(3, 5), 16);
      let B = parseInt(color.substring(5, 7), 16);

      R = parseInt((R * (100 - percent)) / 100);
      G = parseInt((G * (100 - percent)) / 100);
      B = parseInt((B * (100 - percent)) / 100);

      R = R < 255 ? R : 255;
      G = G < 255 ? G : 255;
      B = B < 255 ? B : 255;

      R = Math.round(R);
      G = Math.round(G);
      B = Math.round(B);

      const RR =
        R.toString(16).length === 1 ? "0" + R.toString(16) : R.toString(16);
      const GG =
        G.toString(16).length === 1 ? "0" + G.toString(16) : G.toString(16);
      const BB =
        B.toString(16).length === 1 ? "0" + B.toString(16) : B.toString(16);

      return `#${RR}${GG}${BB}`;
    },
  };

  const appStyle = document.createElement("style");
  appStyle.id = "bhp-app-styles";
  appStyle.textContent = APP_CSS;
  (document.head || document.documentElement).appendChild(appStyle);

  // 液态玻璃折射滤镜：为玻璃控件提供真实的背景位移弯折（Chromium 支持 backdrop-filter: url()）
  (function injectLiquidGlassFilter() {
    try {
      if (document.getElementById("bhp-liquid-glass-svg")) return;
      const svgNS = "http://www.w3.org/2000/svg";
      const svg = document.createElementNS(svgNS, "svg");
      svg.id = "bhp-liquid-glass-svg";
      svg.setAttribute("width", "0");
      svg.setAttribute("height", "0");
      svg.setAttribute("aria-hidden", "true");
      svg.setAttribute("focusable", "false");
      svg.style.position = "absolute";
      svg.style.width = "0";
      svg.style.height = "0";
      svg.style.overflow = "hidden";
      svg.style.pointerEvents = "none";
      const defs = document.createElementNS(svgNS, "defs");
      defs.innerHTML = `
        <filter id="bhp-liquid-glass-refract" x="-12%" y="-12%" width="124%" height="124%" color-interpolation-filters="sRGB">
          <feTurbulence type="fractalNoise" baseFrequency="0.014 0.022" numOctaves="2" seed="11" result="noise"/>
          <feGaussianBlur in="noise" stdDeviation="1.6" result="softNoise"/>
          <feDisplacementMap in="SourceGraphic" in2="softNoise" scale="13" xChannelSelector="R" yChannelSelector="G" result="refracted"/>
        </filter>
        <filter id="bhp-liquid-glass-edge" x="-10%" y="-10%" width="120%" height="120%" color-interpolation-filters="sRGB">
          <feTurbulence type="fractalNoise" baseFrequency="0.02 0.03" numOctaves="1" seed="5" result="edgeNoise"/>
          <feDisplacementMap in="SourceGraphic" in2="edgeNoise" scale="7" xChannelSelector="R" yChannelSelector="G"/>
        </filter>
      `;
      svg.appendChild(defs);
      (document.body || document.documentElement).appendChild(svg);
    } catch (e) {
      // 滤镜注入失败时自动降级为 CSS 模糊玻璃
    }
  })();

  function getToday() {
    return new Date().toISOString().split("T")[0];
  }

  // 面板与设置弹窗滚轮隔离：避免滚动脚本设置时带动宿主页面滚动
  function installScrollIsolation() {
    try {
      if (document.getElementById("bhp-scroll-isolation-style")) return;
      const style = document.createElement("style");
      style.id = "bhp-scroll-isolation-style";
      style.textContent = `
        #boss-pro-panel, #boss-settings-dialog, #boss-activation-dialog, .bhp-modal, #letter-overlay, #guide-tooltip {
          overscroll-behavior: contain !important;
        }
        #boss-pro-panel *, #boss-settings-dialog *, #boss-activation-dialog *, .bhp-modal * {
          overscroll-behavior: contain !important;
        }
        html.bhp-scroll-locked, body.bhp-scroll-locked { overflow: hidden !important; }
      `;
      (document.head || document.documentElement).appendChild(style);

      const ownSelector = "#boss-pro-panel, #boss-settings-dialog, #boss-activation-dialog, .bhp-modal, #letter-overlay, #guide-tooltip, #guide-overlay, #boss-mini-icon";
      const dialogSelector = "#boss-settings-dialog, #boss-activation-dialog, .bhp-modal, #letter-overlay, #guide-overlay";
      const lockBody = () => {
        let locked = false;
        document.querySelectorAll(dialogSelector).forEach((el) => {
          try {
            const st = window.getComputedStyle(el);
            if (st.display !== "none" && st.visibility !== "hidden") locked = true;
          } catch (e) {
            // ignore
          }
        });
        if (document.documentElement) document.documentElement.classList.toggle("bhp-scroll-locked", locked);
        if (document.body) document.body.classList.toggle("bhp-scroll-locked", locked);
      };
      const findScroller = (target) => {
        let node = target;
        while (node && node !== document.body && node !== document.documentElement) {
          if (node.nodeType === 1) {
            try {
              const st = window.getComputedStyle(node);
              if (/(auto|scroll|overlay)/.test(st.overflowY || "") && node.scrollHeight > node.clientHeight + 1) return node;
            } catch (e) {
              // ignore
            }
          }
          node = node.parentElement;
        }
        return null;
      };
      const onWheel = (event) => {
        const target = event.target;
        if (!(target instanceof Element) || !target.closest(ownSelector)) return;
        event.stopPropagation();
        const scroller = findScroller(target);
        if (!scroller) {
          event.preventDefault();
          return;
        }
        const dy = Number(event.deltaY) || 0;
        const atTop = scroller.scrollTop <= 0 && dy < 0;
        const atBottom = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1 && dy > 0;
        if (atTop || atBottom) event.preventDefault();
      };
      window.addEventListener("wheel", onWheel, { capture: true, passive: false });
      const onTouchMove = (event) => {
        const target = event.target;
        if (!(target instanceof Element) || !target.closest(ownSelector)) return;
        if (!findScroller(target)) event.preventDefault();
      };
      window.addEventListener("touchmove", onTouchMove, { capture: true, passive: false });
      const observer = new MutationObserver(lockBody);
      if (document.body) observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["style", "class", "hidden"] });
      document.addEventListener("click", () => setTimeout(lockBody, 0), true);
      lockBody();
    } catch (e) {
      // 忽略滚轮隔离初始化异常
    }
  }

  function startAutoFollowUpWatcher() {
    try {
      if (window.__vahAutoFollowUpWatcherStarted) return;
      window.__vahAutoFollowUpWatcherStarted = true;
      const tick = () => {
        try {
          if (typeof ForceGate !== "undefined" && ForceGate.started && ForceGate.isBlocked()) return;
          if (typeof FollowUpManager === "undefined" || typeof Core === "undefined") return;
          if (!FollowUpManager.getConfig().enabled) return;
          if (Core._followUpBatchRunning) return;
          if (!FollowUpManager.getDueRecords().length) return;
          Core.runFollowUpBatch().catch(() => {});
        } catch (e) {
          // 忽略轮询异常
        }
      };
      setTimeout(tick, 3000);
      window.__vahAutoFollowUpWatcherTimer = setInterval(tick, 8000);
    } catch (e) {
      // 忽略
    }
  }

  async function init() {
    try {
      installScrollIsolation();
      let autoResumeAfterRefresh = false;
      try {
        autoResumeAfterRefresh =
          sessionStorage.getItem("zlAutoResumeAfterRefresh") === "1";
        if (autoResumeAfterRefresh) {
          sessionStorage.removeItem("zlAutoResumeAfterRefresh");
        }
      } catch (e) {
        autoResumeAfterRefresh = false;
      }
      APIInterceptor.init();

      await ActivationManager.initializeActivation();

      const midnight = new Date();
      midnight.setDate(midnight.getDate() + 1);
      midnight.setHours(0, 0, 0, 0);
      setTimeout(() => {
        localStorage.removeItem(STORAGE.AI_COUNT);
        localStorage.removeItem(STORAGE.AI_DATE);
        localStorage.removeItem(STORAGE.LETTER);
      }, midnight - Date.now());
      UI.init();
      AutoUpdate.start();
      BOSSModalGuard.start();
      document.body.style.position = "relative";
      await ForceGate.start();
      if (ForceGate.isBlocked()) {
        return;
      }
      startAutoFollowUpWatcher();
      const today = getToday();
      if (ZhaopinSite.isChatPage()) {
        Core.log("欢迎使用智联智能聊天，我将自动回复 HR 消息！");
      } else {
        if (localStorage.getItem(STORAGE.LETTER) !== today) {
          letter.showLetterToUser();
          localStorage.setItem(STORAGE.LETTER, today);
        } else if (localStorage.getItem(STORAGE.GUIDE) !== "true") {
          guide.showGuideToUser();
          localStorage.setItem(STORAGE.GUIDE, "true");
        }
        Core.log("欢迎使用智联海投助手，我将自动投递岗位！");
      }
      if (autoResumeAfterRefresh && !ZhaopinSite.isChatPage()) {
        setTimeout(() => {
          try {
            if (!state.isRunning) {
              Core.log("岗位列表刷新完成，自动恢复海投任务...");
              toggleProcess();
            }
          } catch (e) {
            Core.log(`自动恢复海投失败: ${e.message}`);
          }
        }, 1800);
      }
      updateNotes.scheduleShow();
    } catch (error) {
      console.error("初始化失败:", error);
      if (typeof showNotification === "function") {
        showNotification("初始化失败，请刷新页面重试", "error");
      }
    }
  }

  window.addEventListener("load", init);

  let lastUrl = location.href;
  new MutationObserver(() => {
    const currentUrl = location.href;
    if (currentUrl !== lastUrl) {
      lastUrl = currentUrl;
      if (UI.currentPageType === UI.PAGE_TYPES.JOB_LIST && !state.isRunning && location.pathname.includes("/jobs")) {
        setTimeout(() => {
          Core.loadAndDisplayComments();
        }, 500);
      }
    }
  }).observe(document, { subtree: true, childList: true });

  function addGreetingItem() {
    if (!state.settings.greetingsList) {
      state.settings.greetingsList = [];
    }

    const hasEmpty = state.settings.greetingsList.some(
      (greeting) => !greeting.content.trim()
    );

    if (hasEmpty) {
      return;
    }

    const newGreeting = {
      id: Date.now().toString(),
      content: "",
    };

    state.settings.greetingsList.push(newGreeting);
    StatePersistence.saveState();
    renderGreetingsList();
  }

  function renderGreetingsList() {
    const greetingsList = document.getElementById("greetings-list");
    if (!greetingsList) return;

    greetingsList.innerHTML = "";

    if (
      !state.settings.greetingsList ||
      state.settings.greetingsList.length === 0
    ) {
      const empty = document.createElement("div");
      empty.className = "bhp-greetings-empty";
      empty.textContent = "暂无自我介绍内容";
      greetingsList.appendChild(empty);
      return;
    }

    state.settings.greetingsList.forEach((greeting, index) => {
      const greetingElement = document.createElement("div");
      greetingElement.className = "greeting-item bhp-greeting-item";

      const indexSpan = document.createElement("span");
      indexSpan.className = "bhp-greeting-index";
      indexSpan.textContent = String(index + 1);

      const input = document.createElement("input");
      input.type = "text";
      input.className = "greeting-input bhp-input bhp-greeting-input";
      input.dataset.id = greeting.id;
      input.value = greeting.content || "";
      input.placeholder = "输入自我介绍内容";

      const deleteBtn = document.createElement("button");
      deleteBtn.type = "button";
      deleteBtn.className = "delete-greeting-btn bhp-btn-icon-danger";
      deleteBtn.dataset.id = greeting.id;
      deleteBtn.textContent = "删除";

      greetingElement.append(indexSpan, input, deleteBtn);
      greetingsList.appendChild(greetingElement);
    });

    attachGreetingEventListeners();
  }

  function attachGreetingEventListeners() {
    document.querySelectorAll(".delete-greeting-btn").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        const greetingId = e.target.dataset.id;
        state.settings.greetingsList = state.settings.greetingsList.filter(
          (g) => g.id !== greetingId
        );
        StatePersistence.saveState();
        renderGreetingsList();
      });
    });

    document.querySelectorAll(".greeting-input").forEach((input) => {
      input.addEventListener("input", (e) => {
        const greetingId = e.target.dataset.id;
        const greeting = state.settings.greetingsList.find(
          (g) => g.id === greetingId
        );
        if (greeting) {
          greeting.content = e.target.value;
          StatePersistence.saveState();
        }
      });
    });
  }

  function loadGreetings() {
    if (!state.settings.greetingsList) {
      state.settings.greetingsList = [];
    }
    renderGreetingsList();
  }

  let resumeSelectedId = null;

  function formatResumeSize(bytes) {
    const value = Number(bytes) || 0;
    if (value <= 0) return "未知大小";
    if (value < 1024) return `${value} B`;
    if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
    return `${(value / 1024 / 1024).toFixed(2)} MB`;
  }

  function renderResumeAnalysis(resume) {
    const box = document.getElementById("resume-analysis-box");
    if (!box) return;
    box.innerHTML = "";
    if (!resume) {
      box.className = "bhp-resume-analysis";
      return;
    }
    const profile = resume.profile || {};
    box.className = "bhp-resume-analysis is-visible";

    const title = document.createElement("div");
    title.className = "bhp-resume-analysis-title";
    const titleText = document.createElement("span");
    titleText.textContent = `简历分析：${resume.name}`;
    const sourceBadge = document.createElement("span");
    sourceBadge.className =
      "bhp-resume-badge" + (resume.aiAnalyzed ? " is-ai" : "");
    sourceBadge.textContent = resume.aiAnalyzed ? "AI 已深度分析" : "本地解析";
    title.append(titleText, sourceBadge);
    box.appendChild(title);

    const addListRow = (label, items, emptyText) => {
      const row = document.createElement("div");
      row.className = "bhp-resume-profile-row";
      const labelEl = document.createElement("span");
      labelEl.className = "bhp-resume-profile-label";
      labelEl.textContent = `${label}：`;
      row.appendChild(labelEl);
      if (Array.isArray(items) && items.length) {
        const list = document.createElement("ul");
        list.className = "bhp-resume-list";
        items.forEach((item) => {
          const li = document.createElement("li");
          li.textContent = String(item);
          list.appendChild(li);
        });
        row.appendChild(list);
      } else {
        const empty = document.createElement("span");
        empty.className = "bhp-resume-analysis-empty";
        empty.textContent = emptyText;
        row.appendChild(empty);
      }
      box.appendChild(row);
    };

    // 基本信息
    const basicRow = document.createElement("div");
    basicRow.className = "bhp-resume-profile-row";
    const basicLabel = document.createElement("span");
    basicLabel.className = "bhp-resume-profile-label";
    basicLabel.textContent = "基本信息：";
    const basicValue = document.createElement("span");
    const basics = [];
    if (profile.name) basics.push(profile.name);
    if (profile.years !== undefined && profile.years !== null) {
      basics.push(`${profile.years} 年经验`);
    }
    if (Array.isArray(profile.targetPositions) && profile.targetPositions.length) {
      basics.push(`求职意向：${profile.targetPositions.join("、")}`);
    }
    basicValue.textContent = basics.length ? basics.join(" · ") : "未识别到姓名/年限";
    basicRow.append(basicLabel, basicValue);
    box.appendChild(basicRow);

    if (profile.summary) {
      const summaryRow = document.createElement("div");
      summaryRow.className = "bhp-resume-profile-row";
      const summaryLabel = document.createElement("span");
      summaryLabel.className = "bhp-resume-profile-label";
      summaryLabel.textContent = "亮点总结：";
      const summaryText = document.createElement("span");
      summaryText.textContent = profile.summary;
      summaryRow.append(summaryLabel, summaryText);
      box.appendChild(summaryRow);
    }

    // 核心技能
    const skillRow = document.createElement("div");
    skillRow.className = "bhp-resume-profile-row";
    const skillLabel = document.createElement("span");
    skillLabel.className = "bhp-resume-profile-label";
    skillLabel.textContent = "核心技能：";
    skillRow.appendChild(skillLabel);
    if (Array.isArray(profile.skills) && profile.skills.length) {
      const chips = document.createElement("div");
      chips.className = "bhp-resume-chips";
      profile.skills.slice(0, 18).forEach((skill) => {
        const chip = document.createElement("span");
        chip.className = "bhp-chip";
        chip.textContent = String(skill);
        chips.appendChild(chip);
      });
      skillRow.appendChild(chips);
    } else {
      const empty = document.createElement("span");
      empty.className = "bhp-resume-analysis-empty";
      empty.textContent = "暂无，点击「AI 分析」自动提取";
      skillRow.appendChild(empty);
    }
    box.appendChild(skillRow);

    addListRow("工作经验", profile.experience, "暂无，点击「AI 分析」自动提取");
    addListRow("教育背景", profile.education, "暂无，点击「AI 分析」自动提取");

    // 查看原文
    const rawToggle = document.createElement("button");
    rawToggle.type = "button";
    rawToggle.className = "bhp-resume-raw-toggle";
    rawToggle.textContent = "查看提取的简历原文";
    const rawText = document.createElement("div");
    rawText.className = "bhp-resume-raw-text";
    rawText.textContent = resume.text || "（未提取到文字内容）";
    rawToggle.addEventListener("click", () => {
      const visible = rawText.classList.toggle("is-visible");
      rawToggle.textContent = visible ? "收起简历原文" : "查看提取的简历原文";
    });
    box.append(rawToggle, rawText);
  }

  function renderResumeLibrary() {
    const list = document.getElementById("resume-library-list");
    const status = document.getElementById("resume-upload-status");
    const uploadBtn = document.getElementById("resume-upload-btn");
    if (!list) return;

    const resumes = ResumeManager.getAll();
    const locked = !state.activation.isActivated;

    if (uploadBtn) {
      uploadBtn.disabled = locked;
      uploadBtn.classList.toggle("is-locked", locked);
      uploadBtn.title = locked ? "激活 VIP 后可上传简历" : "";
    }
    if (status) {
      status.textContent = `支持 PDF / Word（.doc/.docx）/ TXT，最多 ${MAX_RESUME_COUNT} 份 · 已上传 ${resumes.length} 份 · 已投递公司缓存 ${ApplicationStore.getAppliedCount()} 家`;
    }

    list.innerHTML = "";
    if (!resumes.length) {
      const empty = document.createElement("div");
      empty.className = "bhp-resume-empty";
      empty.textContent = "还没有上传简历。上传后会自动解析，并可点击「AI 分析」提取核心技能、工作经验与教育背景。";
      list.appendChild(empty);
      resumeSelectedId = null;
      renderResumeAnalysis(null);
      return;
    }

    if (!resumeSelectedId || !resumes.some((r) => r.id === resumeSelectedId)) {
      const active = ResumeManager.getActiveResume();
      resumeSelectedId = active ? active.id : resumes[0].id;
    }

    resumes.forEach((resume) => {
      const card = document.createElement("div");
      card.className =
        "bhp-resume-card" + (resume.id === resumeSelectedId ? " is-selected" : "");

      const head = document.createElement("div");
      head.className = "bhp-resume-card-head";
      const name = document.createElement("span");
      name.className = "bhp-resume-card-name";
      name.textContent = resume.name;
      name.title = resume.name;
      head.appendChild(name);

      const formatBadge = document.createElement("span");
      formatBadge.className = "bhp-resume-badge";
      formatBadge.textContent = String(resume.format || "").toUpperCase() || "FILE";
      head.appendChild(formatBadge);

      if (resume.isDefault) {
        const defaultBadge = document.createElement("span");
        defaultBadge.className = "bhp-resume-badge is-default";
        defaultBadge.textContent = "默认";
        head.appendChild(defaultBadge);
      }

      const aiBadge = document.createElement("span");
      aiBadge.className = "bhp-resume-badge" + (resume.aiAnalyzed ? " is-ai" : " is-warn");
      aiBadge.textContent = resume.aiAnalyzed ? "AI 已分析" : "待 AI 分析";
      head.appendChild(aiBadge);

      const meta = document.createElement("div");
      meta.className = "bhp-resume-card-meta";
      const profile = resume.profile || {};
      const metaParts = [
        formatResumeSize(resume.size),
        `提取 ${String(resume.text || "").length} 字`,
        `${Array.isArray(profile.skills) ? profile.skills.length : 0} 项技能`,
      ];
      if (Array.isArray(profile.experience) && profile.experience.length) {
        metaParts.push(`${profile.experience.length} 条经历`);
      }
      meta.textContent = metaParts.join(" · ");

      const actions = document.createElement("div");
      actions.className = "bhp-resume-card-actions";

      const viewBtn = document.createElement("button");
      viewBtn.type = "button";
      viewBtn.className = "bhp-btn bhp-btn-soft bhp-btn-sm";
      viewBtn.textContent = resume.id === resumeSelectedId ? "收起分析" : "查看分析";
      viewBtn.addEventListener("click", () => {
        if (resumeSelectedId === resume.id) {
          resumeSelectedId = null;
          renderResumeLibrary();
        } else {
          resumeSelectedId = resume.id;
          renderResumeLibrary();
        }
      });

      const aiBtn = document.createElement("button");
      aiBtn.type = "button";
      aiBtn.className = "bhp-resume-ai-btn bhp-btn bhp-btn-soft bhp-btn-sm";
      aiBtn.dataset.id = resume.id;
      aiBtn.textContent = resume.aiAnalyzed ? "重新 AI 分析" : "AI 分析";
      if (locked) {
        aiBtn.disabled = true;
        aiBtn.title = "激活 VIP 后可进行 AI 深度分析";
      }
      aiBtn.addEventListener("click", () => {
        analyzeResumeById(resume.id);
      });

      const defaultBtn = document.createElement("button");
      defaultBtn.type = "button";
      defaultBtn.className = "bhp-btn bhp-btn-ghost bhp-btn-sm";
      defaultBtn.textContent = resume.isDefault ? "当前默认" : "设为默认";
      defaultBtn.disabled = locked || !!resume.isDefault;
      defaultBtn.addEventListener("click", () => {
        if (!state.activation.isActivated) {
          showActivationDialog();
          return;
        }
        ResumeManager.setDefault(resume.id);
        Core.log(`已设置默认简历：${resume.name}`);
        renderResumeLibrary();
      });

      const deleteBtn = document.createElement("button");
      deleteBtn.type = "button";
      deleteBtn.className = "bhp-btn bhp-btn-ghost bhp-btn-sm";
      deleteBtn.textContent = "删除";
      if (locked) deleteBtn.disabled = true;
      deleteBtn.addEventListener("click", () => {
        if (!state.activation.isActivated) {
          showActivationDialog();
          return;
        }
        if (!window.confirm(`确定删除简历「${resume.name}」吗？`)) return;
        ResumeManager.remove(resume.id);
        if (resumeSelectedId === resume.id) resumeSelectedId = null;
        Core.log(`已删除简历：${resume.name}`);
        renderResumeLibrary();
        showNotification("简历已删除");
      });

      actions.append(viewBtn, aiBtn, defaultBtn, deleteBtn);
      card.append(head, meta, actions);
      card.addEventListener("click", (e) => {
        if (e.target.closest("button")) return;
        resumeSelectedId = resume.id;
        renderResumeLibrary();
      });
      list.appendChild(card);
    });

    const selected = ResumeManager.findById(resumeSelectedId);
    renderResumeAnalysis(selected);
  }

  async function analyzeResumeById(id, options = {}) {
    if (!state.activation.isActivated) {
      showActivationDialog();
      return;
    }
    const resume = ResumeManager.findById(id);
    if (!resume) return;
    const config = AIService.getConfig();
    if (!config.baseUrl || !config.apiKey || !config.model) {
      showNotification("请先配置 AI 模型接口，再进行 AI 简历分析", "error");
      return;
    }
    const btn = document.querySelector(
      `.bhp-resume-ai-btn[data-id="${id}"]`
    );
    const originalText = btn ? btn.textContent : "";
    if (btn) {
      btn.disabled = true;
      btn.textContent = "AI 分析中...";
    }
    try {
      Core.log(`AI 正在分析简历「${resume.name}」...`);
      const aiProfile = await AIService.analyzeResume(resume.text);
      const merged = ResumeAnalyzer.merge(resume.profile, aiProfile);
      ResumeManager.updateProfile(id, merged, true);
      resumeSelectedId = id;
      Core.log(
        `简历「${resume.name}」AI 分析完成：${merged.skills.slice(0, 5).join("、") || merged.summary || "已更新"}`
      );
      if (!options.silentSuccess) {
        showNotification("简历 AI 分析完成");
      } else {
        Core.log("已自动完成简历 AI 分析");
      }
    } catch (error) {
      Core.log(`简历 AI 分析失败: ${error.message}`);
      showNotification("AI 分析失败：" + error.message, "error");
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = originalText || "AI 分析";
      }
      renderResumeLibrary();
    }
  }

  async function handleResumeUpload(file) {
    if (!state.activation.isActivated) {
      showActivationDialog();
      return;
    }
    const fileName = String(file?.name || "");
    const ext = (fileName.split(".").pop() || "").toLowerCase();
    if (!["pdf", "doc", "docx", "txt"].includes(ext)) {
      showNotification("仅支持 PDF、Word（.doc / .docx）和 TXT 格式的简历", "error");
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      showNotification("简历文件不能超过 8MB", "error");
      return;
    }

    const uploadBtn = document.getElementById("resume-upload-btn");
    const status = document.getElementById("resume-upload-status");
    const previousStatus = status ? status.textContent : "";
    if (uploadBtn) uploadBtn.disabled = true;
    if (status) status.textContent = `正在解析「${fileName}」...`;
    try {
      const parsed = await ResumeParser.extractText(file);
      const text = String(parsed.text || "").trim();
      if (text.replace(/\s/g, "").length < 10) {
        throw new Error(
          "未能从文件中提取到有效文字（扫描版 PDF / 图片简历请先转换为文字版）"
        );
      }
      const resume = ResumeManager.add({
        name: fileName,
        size: file.size,
        type: file.type,
        format: parsed.format,
        text,
      });
      resumeSelectedId = resume.id;
      Core.log(
        `已上传简历「${resume.name}」，提取 ${text.length} 字，本地解析出 ${resume.profile.skills.length} 项技能`
      );
      renderResumeLibrary();
      showNotification("简历上传成功");
      const config = AIService.getConfig();
      if (config.baseUrl && config.apiKey && config.model) {
        await analyzeResumeById(resume.id, { silentSuccess: true });
      } else {
        showNotification("已完成本地解析，配置 AI 接口后可点击「AI 分析」", "info");
      }
    } catch (error) {
      Core.log(`简历解析失败: ${error.message}`);
      showNotification("简历解析失败：" + error.message, "error");
      if (status) status.textContent = previousStatus;
    } finally {
      if (uploadBtn) uploadBtn.disabled = !state.activation.isActivated;
      renderResumeLibrary();
    }
  }

  function createAnalyticsSection(titleText, subtitleText) {
    const section = document.createElement("div");
    section.className = "bhp-analytics-section";
    const title = document.createElement("div");
    title.className = "bhp-analytics-section-title";
    const main = document.createElement("span");
    main.textContent = titleText;
    title.appendChild(main);
    if (subtitleText) {
      const sub = document.createElement("span");
      sub.className = "bhp-analytics-section-sub";
      sub.textContent = subtitleText;
      title.appendChild(sub);
    }
    section.appendChild(title);
    return section;
  }

  function buildDistributionList(items, total) {
    const list = document.createElement("div");
    list.className = "bhp-dist-list";
    const maxCount = Math.max(1, ...items.map((item) => item.count));
    items.forEach((item, index) => {
      const row = document.createElement("div");
      row.className = `bhp-dist-row is-${(index % 6) + 1}`;
      const name = document.createElement("span");
      name.className = "bhp-dist-name";
      name.textContent = item.name;
      name.title = item.name;
      const track = document.createElement("div");
      track.className = "bhp-dist-track";
      const fill = document.createElement("div");
      fill.className = "bhp-dist-fill";
      fill.style.width = `${Math.max(4, Math.round((item.count / maxCount) * 100))}%`;
      track.appendChild(fill);
      const count = document.createElement("span");
      count.className = "bhp-dist-count";
      const pct = total > 0 ? Math.round((item.count / total) * 100) : 0;
      count.textContent = `${item.count} 个 · ${pct}%`;
      row.append(name, track, count);
      list.appendChild(row);
    });
    return list;
  }

  function renderAnalyticsPanel() {
    const panel = document.getElementById("analytics-settings-panel");
    if (!panel) return;
    panel.innerHTML = "";

    if (!isVipActive()) {
      const lock = document.createElement("div");
      lock.className = "bhp-analytics-lock";
      const icon = document.createElement("div");
      icon.className = "bhp-analytics-lock-icon";
      icon.textContent = "🔒";
      const title = document.createElement("div");
      title.className = "bhp-analytics-lock-title";
      title.textContent = "投递数据分析（VIP）";
      const desc = document.createElement("div");
      desc.className = "bhp-analytics-lock-desc";
      desc.textContent =
        "实时记录每次投递与 HR 反馈，可视化分析投递趋势、岗位分布、地区分布与面试/拒绝情况。激活 VIP 后即可查看。";
      const activateBtn = document.createElement("button");
      activateBtn.type = "button";
      activateBtn.id = "analytics-activate-btn";
      activateBtn.className = "bhp-btn bhp-btn-primary bhp-btn-sm";
      activateBtn.textContent = "立即激活";
      activateBtn.addEventListener("click", () => showActivationDialog());
      lock.append(icon, title, desc, activateBtn);
      panel.appendChild(lock);
      return;
    }

    const stats = ApplicationStore.getStats(14);
    const wrap = document.createElement("div");
    wrap.className = "bhp-analytics";

    // 顶部标题与操作按钮
    const top = document.createElement("div");
    top.className = "bhp-analytics-top";
    const title = document.createElement("div");
    title.className = "bhp-analytics-title";
    title.textContent = "投递数据分析";
    const actions = document.createElement("div");
    actions.className = "bhp-analytics-actions";

    const exportBtn = document.createElement("button");
    exportBtn.type = "button";
    exportBtn.id = "analytics-export-btn";
    exportBtn.className = "bhp-btn bhp-btn-soft bhp-btn-sm";
    exportBtn.textContent = "导出 CSV";
    exportBtn.addEventListener("click", () => {
      try {
        const csv = ApplicationStore.toCSV();
        const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = `智联投递数据-${getToday()}.csv`;
        document.body.appendChild(link);
        link.click();
        setTimeout(() => {
          link.remove();
          URL.revokeObjectURL(url);
        }, 500);
        showNotification("已导出投递数据 CSV");
      } catch (error) {
        showNotification("导出失败：" + error.message, "error");
      }
    });

    const clearBtn = document.createElement("button");
    clearBtn.type = "button";
    clearBtn.id = "analytics-clear-btn";
    clearBtn.className = "bhp-btn bhp-btn-ghost bhp-btn-sm";
    clearBtn.textContent = "清空记录";
    clearBtn.addEventListener("click", () => {
      if (!window.confirm("确定清空所有投递统计记录吗？已投递公司去重缓存不受影响。")) {
        return;
      }
      ApplicationStore.clearRecords();
      renderAnalyticsPanel();
      showNotification("投递记录已清空");
    });

    const resetDedupeBtn = document.createElement("button");
    resetDedupeBtn.type = "button";
    resetDedupeBtn.id = "analytics-reset-dedupe-btn";
    resetDedupeBtn.className = "bhp-btn bhp-btn-ghost bhp-btn-sm";
    resetDedupeBtn.textContent = "重置去重缓存";
    resetDedupeBtn.addEventListener("click", () => {
      if (!window.confirm("确定清空已投递公司去重缓存吗？清空后同一公司可能被再次投递。")) {
        return;
      }
      ApplicationStore.clearAppliedCache();
      renderResumeLibrary();
      renderAnalyticsPanel();
      showNotification("公司去重缓存已重置");
    });

    const resetEndedBtn = document.createElement("button");
    resetEndedBtn.type = "button";
    resetEndedBtn.id = "analytics-reset-ended-btn";
    resetEndedBtn.className = "bhp-btn bhp-btn-ghost bhp-btn-sm";
    resetEndedBtn.textContent = "清空拒绝标记";
    resetEndedBtn.addEventListener("click", () => {
      if (!window.confirm("确定清空对话结束标记吗？已拒绝/婉拒的对话之后可能重新触发自动回复。")) {
        return;
      }
      ApplicationStore.clearEndedConversations();
      showNotification("对话结束标记已清空");
    });

    actions.append(exportBtn, clearBtn, resetDedupeBtn, resetEndedBtn);
    top.append(title, actions);
    wrap.appendChild(top);

    // 汇总卡片
    const cards = document.createElement("div");
    cards.className = "bhp-analytics-cards";
    const cardConfigs = [
      { label: "总投递", value: stats.total, cls: "is-primary" },
      { label: "今日投递", value: stats.today, cls: "" },
      { label: "近 7 天", value: stats.last7, cls: "" },
      { label: "收到回复", value: stats.replied, cls: "is-success" },
      { label: "未回复", value: stats.noReply, cls: "" },
      { label: "已读不回", value: stats.readNoReply, cls: "is-warning" },
      { label: "约面试", value: stats.interview, cls: "is-warning" },
      { label: "被拒绝/婉拒", value: stats.rejected, cls: "is-danger" },
    ];
    cardConfigs.forEach((cfg) => {
      const card = document.createElement("div");
      card.className = `bhp-analytics-card ${cfg.cls}`.trim();
      const value = document.createElement("div");
      value.className = "bhp-analytics-card-value";
      value.textContent = String(cfg.value);
      const label = document.createElement("div");
      label.className = "bhp-analytics-card-label";
      label.textContent = cfg.label;
      card.append(value, label);
      cards.appendChild(card);
    });
    wrap.appendChild(cards);

    if (stats.total === 0) {
      const empty = document.createElement("div");
      empty.className = "bhp-analytics-section bhp-analytics-empty";
      empty.textContent =
        "暂无投递记录。启动海投或在聊天页处理 HR 消息后，这里会实时统计投递趋势、岗位分布、地区分布与 HR 反馈。";
      wrap.appendChild(empty);
    } else {
      // 投递趋势（近 14 天）
      const trendSection = createAnalyticsSection(
        "投递趋势",
        "近 14 天每日投递数量"
      );
      const chart = document.createElement("div");
      chart.className = "bhp-trend-chart";
      const maxTrend = Math.max(1, ...stats.trend.map((d) => d.count));
      const maxBarHeight = 86;
      stats.trend.forEach((day) => {
        const col = document.createElement("div");
        col.className =
          "bhp-trend-col" +
          (day.isToday ? " is-today" : "") +
          (day.count === 0 ? " is-zero" : "");
        const count = document.createElement("div");
        count.className = "bhp-trend-count";
        count.textContent = day.count > 0 ? String(day.count) : "";
        const barWrap = document.createElement("div");
        barWrap.className = "bhp-trend-bar-wrap";
        const bar = document.createElement("div");
        bar.className = "bhp-trend-bar";
        const barHeight =
          day.count > 0
            ? Math.max(6, Math.round((day.count / maxTrend) * maxBarHeight))
            : 3;
        bar.style.height = `${barHeight}px`;
        bar.title = `${day.key}：${day.count} 次投递`;
        barWrap.appendChild(bar);
        const label = document.createElement("div");
        label.className = "bhp-trend-label";
        label.textContent = day.label;
        col.append(count, barWrap, label);
        chart.appendChild(col);
      });
      trendSection.appendChild(chart);
      wrap.appendChild(trendSection);

      // 岗位分布
      const titleSection = createAnalyticsSection("岗位分布", "投递最多的岗位 TOP 6");
      titleSection.appendChild(buildDistributionList(stats.byTitle, stats.total));
      wrap.appendChild(titleSection);

      // 地区分布
      const locationSection = createAnalyticsSection("地区分布", "投递最多的地区 TOP 6");
      locationSection.appendChild(
        buildDistributionList(stats.byLocation, stats.total)
      );
      wrap.appendChild(locationSection);

      // 状态分布
      const statusSection = createAnalyticsSection("当前状态分布", "按最近一次对话结果统计");
      statusSection.appendChild(
        buildDistributionList(
          stats.statusList.map((item) => ({ name: item.name, count: item.count })),
          stats.total
        )
      );
      wrap.appendChild(statusSection);
    }

    const footnote = document.createElement("div");
    footnote.className = "bhp-analytics-footnote";
    footnote.textContent = `已投递公司本地去重缓存：${stats.appliedCompanies} 家 · 所有数据仅保存在本地浏览器`;
    wrap.appendChild(footnote);

    panel.appendChild(wrap);
  }

  function loadSettingsIntoUI() {
    const aiRoleInput = document.getElementById("ai-role-input");
    if (aiRoleInput) {
      aiRoleInput.value = settings.ai.role;
    }

    const aiProviderSelect = document.getElementById("ai-provider-select");
    const aiProviderKey = AI_PROVIDERS[settings.ai.provider]
      ? settings.ai.provider
      : "deepseek";
    const aiPreset = AI_PROVIDERS[aiProviderKey];
    if (aiProviderSelect) {
      aiProviderSelect.value = aiProviderKey;
    }
    const aiBaseUrlInput = document.getElementById("ai-base-url-input");
    if (aiBaseUrlInput) {
      aiBaseUrlInput.value = settings.ai.baseUrl || aiPreset.baseUrl || "";
    }
    const aiApiKeyInput = document.getElementById("ai-api-key-input");
    if (aiApiKeyInput) {
      aiApiKeyInput.value = settings.ai.apiKey || "";
    }
    const aiModelInput = document.getElementById("ai-model-input");
    const aiModelValue = settings.ai.model || aiPreset.defaultModel || "";
    if (aiModelInput) {
      aiModelInput.value = aiModelValue;
    }
    updateAIModelOptions(aiProviderKey, aiModelValue);
    const aiTemperatureInput = document.getElementById("ai-temperature-input");
    if (aiTemperatureInput) {
      aiTemperatureInput.value =
        settings.ai.temperature === null ||
        settings.ai.temperature === undefined
          ? ""
          : String(settings.ai.temperature);
    }
    const aiMaxTokensInput = document.getElementById("ai-max-tokens-input");
    if (aiMaxTokensInput) {
      aiMaxTokensInput.value = String(settings.ai.maxTokens || 512);
    }
    const aiTestStatus = document.getElementById("ai-test-status");
    if (aiTestStatus) {
      aiTestStatus.className = "";
      aiTestStatus.textContent = "填写完成后可点击测试连接";
    }

    const greetPreviewStatus = document.getElementById("greet-preview-status");
    if (greetPreviewStatus) {
      greetPreviewStatus.className = "";
      greetPreviewStatus.textContent = "结合默认简历与目标岗位生成个性化开场白";
    }

    renderResumeLibrary();

    const autoReplyInput = document.getElementById("toggle-auto-reply-mode");
    if (autoReplyInput) {
      autoReplyInput.checked = isVipActive() && settings.autoReply;
    }

    const desktopNotifyInput = document.getElementById("toggle-desktop-notify");
    if (desktopNotifyInput) {
      desktopNotifyInput.checked = settings.desktopNotify !== false;
    }

    const autoTakeoverInput = document.getElementById(
      "toggle-auto-takeover-key-message"
    );
    if (autoTakeoverInput) {
      autoTakeoverInput.checked =
        isVipActive() && settings.autoTakeoverOnKeyMessage !== false;
    }

    const autoSendResumeInput = document.getElementById("toggle-auto-send-resume");
    if (autoSendResumeInput) {
      autoSendResumeInput.checked = settings.useAutoSendResume;
    }

    const dynamicGreetingInput = document.getElementById(
      "toggle-dynamic-greeting"
    );
    if (dynamicGreetingInput) {
      dynamicGreetingInput.checked = settings.dynamicGreeting;
    }

    const autoResumeMentionInput = document.getElementById(
      "toggle-auto-resume-mention"
    );
    if (autoResumeMentionInput) {
      autoResumeMentionInput.checked = settings.autoResumeOnMention;
    }

    const dedupeCompaniesInput = document.getElementById(
      "toggle-dedupe-companies"
    );
    if (dedupeCompaniesInput) {
      dedupeCompaniesInput.checked = settings.dedupeCompanies;
    }

    const humanizeInput = document.getElementById("toggle-humanize-mode");
    if (humanizeInput) {
      humanizeInput.checked = settings.humanizeMode;
    }

    const excludeHeadhuntersInput = document.getElementById(
      "toggle-exclude-headhunters"
    );
    if (excludeHeadhuntersInput) {
      excludeHeadhuntersInput.checked = settings.excludeHeadhunters;
    }

    const autoSendImageResumeInput = document.getElementById(
      "toggle-auto-send-image-resume"
    );
    if (autoSendImageResumeInput) {
      autoSendImageResumeInput.checked = settings.useAutoSendImageResume;
    }

    const dailyLimitInput = document.getElementById("daily-limit-input");
    if (dailyLimitInput) {
      dailyLimitInput.value = String(settings.dailyApplyLimit ?? 0);
    }

    const randomDelayInput = document.getElementById("toggle-random-delay");
    if (randomDelayInput) {
      randomDelayInput.checked = settings.randomDelayEnabled;
    }

    const randomDelayMinInput = document.getElementById("random-delay-min");
    if (randomDelayMinInput) {
      randomDelayMinInput.value = String(settings.randomDelayMin ?? 0);
    }

    const randomDelayMaxInput = document.getElementById("random-delay-max");
    if (randomDelayMaxInput) {
      randomDelayMaxInput.value = String(settings.randomDelayMax ?? 0);
    }

    const randomDelayInputs = document.getElementById("random-delay-inputs");
    if (randomDelayInputs) {
      randomDelayInputs.style.opacity = settings.randomDelayEnabled
        ? "1"
        : "0.5";
      randomDelayInputs.style.pointerEvents = settings.randomDelayEnabled
        ? "auto"
        : "none";
    }

    const activeHoursInputEl = document.getElementById("active-hours-input");
    if (activeHoursInputEl) {
      activeHoursInputEl.value = settings.activeHours || "";
    }

    const dailyStartInputEl = document.getElementById("daily-start-time-input");
    if (dailyStartInputEl) {
      const parsedDailyStart = parseDailyStartTime(settings.dailyStartTime);
      dailyStartInputEl.value =
        parsedDailyStart == null ? "" : formatDailyStartTime(parsedDailyStart);
    }
    const weekdaysWrapEl = document.getElementById("delivery-weekdays-wrap");
    if (weekdaysWrapEl && typeof weekdaysWrapEl.__refresh === "function") {
      weekdaysWrapEl.__refresh();
    }

    const autoShutdownInputEl = document.getElementById("toggle-auto-shutdown-enabled");
    if (autoShutdownInputEl) {
      autoShutdownInputEl.checked =
        isVipActive() && !!settings.autoShutdownEnabled;
    }

    const autoShutdownDelayInputEl = document.getElementById("auto-shutdown-delay");
    if (autoShutdownDelayInputEl) {
      autoShutdownDelayInputEl.value = String(settings.autoShutdownDelaySec ?? 60);
    }

    const shutdownTokenInputEl = document.getElementById("shutdown-helper-token");
    if (shutdownTokenInputEl) {
      shutdownTokenInputEl.value = settings.shutdownHelperToken || "";
    }

    syncToggleVisuals();
    updateStatusOptions();
    loadGreetings();

    const analyticsPanelEl = document.getElementById(
      "analytics-settings-panel"
    );
    if (analyticsPanelEl && analyticsPanelEl.style.display !== "none") {
      renderAnalyticsPanel();
    }
    if (document.getElementById("data-tools-panel")) {
      refreshDataToolsPanel();
    }
  }
})();