"""Stable error codes and the one sentence each shows, in English and Chinese."""

from __future__ import annotations

from typing import Literal

ErrorCode = Literal[
    "machine_offline",
    "machine_not_linked",
    "machine_outdated",
    "snapshot_unavailable",
    "not_held",
    "unknown_listing",
    "scope_denied",
    "invalid_arguments",
    "rate_limited",
    "evidence_expired",
    "evidence_not_found",
    "draft_limit_reached",
    "deadline_exceeded",
    "pack_rejected",
    "not_available",
    "internal_error",
]

# Placeholders in braces are filled by whoever reports the error.
ERRORS: dict[str, dict[str, str]] = {
    "machine_offline": {
        "en": "Trading Max is offline. It was last online at {last_seen}.",
        "zh": "Trading Max 目前离线，上次在线时间是 {last_seen}。",
    },
    "machine_not_linked": {
        "en": (
            "Trading Max is not linked to this account yet. In Trading Max, open Settings, "
            "Connected AI, and choose Connect."
        ),
        "zh": "Trading Max 还没有连接到这个账户。请在 Trading Max 中打开 设置 → 已连接的 AI，然后选择 连接。",
    },
    "machine_outdated": {
        "en": "Trading Max needs an update to answer this. Update to {required} or later.",
        "zh": "需要更新 Trading Max 才能回答。请更新到 {required} 或更高版本。",
    },
    "snapshot_unavailable": {
        "en": "The portfolio data this needs is not available yet.",
        "zh": "所需的组合数据暂时不可用。",
    },
    "not_held": {
        "en": "This security is not in the selected accounts.",
        "zh": "所选账户中没有这只证券。",
    },
    "unknown_listing": {
        "en": "This ticker could not be matched to a listing.",
        "zh": "无法把这个代码匹配到具体的证券。",
    },
    "scope_denied": {
        "en": "This agent is not allowed to read this. Change its access on Max Connect.",
        "zh": "这个 AI 没有读取这项内容的权限，可以在 Max Connect 中修改。",
    },
    "invalid_arguments": {
        "en": "The request was not valid: {detail}.",
        "zh": "请求无效：{detail}。",
    },
    "rate_limited": {
        "en": "Too many requests. Try again shortly.",
        "zh": "请求过于频繁，请稍后再试。",
    },
    "evidence_expired": {
        "en": "The data behind this fact is no longer kept.",
        "zh": "这条事实背后的数据已不再保留。",
    },
    "evidence_not_found": {
        "en": "There is no fact with this id.",
        "zh": "找不到这个编号对应的事实。",
    },
    "draft_limit_reached": {
        "en": "This agent has reached its limit of drafts waiting for approval.",
        "zh": "这个 AI 待批准的草稿已达上限。",
    },
    "deadline_exceeded": {
        "en": "Trading Max took too long to answer.",
        "zh": "Trading Max 响应超时。",
    },
    "pack_rejected": {
        "en": "The answer did not pass the connector's checks and was withheld.",
        "zh": "回答未通过连接器的检查，已被拦截。",
    },
    "not_available": {
        "en": "This is not available yet.",
        "zh": "暂不支持。",
    },
    "internal_error": {
        "en": "Something went wrong in Trading Max.",
        "zh": "Trading Max 出现了内部错误。",
    },
}
