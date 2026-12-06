'use strict';

const fs = require('fs');
const fsp = require('fs').promises;
const path = require('path');
const fqsign = require('./fqsign.js');

/**
 * Extract URL from text (e.g. copied share text from Douyin)
 */
function extractDouyinUrl(text) {
  if (!text) return null;
  const match = text.match(/https?:\/\/[^\s"'<>]+/);
  return match ? match[0] : null;
}

/**
 * Follow redirects to find the canonical Douyin URL containing the aweme_id / video ID
 */
async function resolveDouyinRedirect(rawUrl) {
  let currentUrl = rawUrl;
  for (let i = 0; i < 5; i++) {
    const res = await fetch(currentUrl, {
      method: 'GET',
      redirect: 'manual',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'
      }
    });

    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (loc) {
        currentUrl = loc.startsWith('http') ? loc : new URL(loc, currentUrl).href;
        continue;
      }
    }
    break;
  }
  return currentUrl;
}

/**
 * Extract aweme_id from Douyin URL
 */
function parseAwemeId(url) {
  if (!url) return null;
  // If pure digits were provided
  if (/^\d{15,22}$/.test(url.trim())) {
    return url.trim();
  }

  // Check /video/(\d+) or /note/(\d+) or modal_id=(\d+)
  const videoMatch = url.match(/\/(?:video|note)\/(\d+)/);
  if (videoMatch) return videoMatch[1];

  const modalMatch = url.match(/[?&]modal_id=(\d+)/);
  if (modalMatch) return modalMatch[1];

  const idMatch = url.match(/[?&]id=(\d+)/);
  if (idMatch) return idMatch[1];

  return null;
}

/**
 * Fetch video details via signed mobile feed RPC (aid=1128)
 */
async function fetchDouyinDetail(awemeId) {
  const queryStr = `aweme_id=${awemeId}&aid=1128&version_code=290100&version_name=29.1.0&device_platform=android&os_version=12`;
  const params = new fqsign.OrderedParams(queryStr);
  const endpoint = 'https://aweme.snssdk.com/aweme/v1/feed/';
  const dev = {
    deviceId: fqsign.randomDecimalId ? fqsign.randomDecimalId() : '179507349267234',
    installId: fqsign.randomDecimalId ? fqsign.randomDecimalId() : '179507349267234'
  };

  const signed = fqsign.signRequest(endpoint, params, null, dev);

  const res = await fetch(signed.url, {
    method: 'GET',
    headers: signed.headers,
    signal: AbortSignal.timeout(15000)
  });

  if (!res.ok) {
    throw new Error(`Douyin API error (HTTP ${res.status})`);
  }

  const data = await res.json();
  const aweme = data.aweme_list && data.aweme_list[0];
  if (!aweme) {
    throw new Error('Douyin video not found or private');
  }

  const isImages = Array.isArray(aweme.images) && aweme.images.length > 0;
  const playUrls = aweme.video?.play_addr?.url_list || [];
  // Select highest resolution or fallback
  const rawPlayUrl = playUrls[0] || '';
  // Amemv play URL without watermark
  const playUrl = rawPlayUrl.replace('playwm', 'play');

  const images = isImages ? aweme.images.map(img => (img.url_list && img.url_list[0]) || '') : [];

  return {
    id: aweme.aweme_id || awemeId,
    type: isImages ? 'image' : 'video',
    title: (aweme.desc || 'douyin_video').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim(),
    rawTitle: aweme.desc || '',
    author: {
      name: aweme.author?.nickname || 'Unknown',
      uid: aweme.author?.uid,
      secUid: aweme.author?.sec_uid,
      avatar: aweme.author?.avatar_thumb?.url_list?.[0] || ''
    },
    cover: aweme.video?.cover?.url_list?.[0] || images[0] || '',
    duration: aweme.duration ? Math.round(aweme.duration / 1000) : 0,
    width: aweme.video?.width || 1080,
    height: aweme.video?.height || 1920,
    playUrl,
    musicUrl: aweme.music?.play_url?.url_list?.[0] || '',
    musicTitle: aweme.music?.title || '',
    images,
    stats: {
      diggCount: aweme.statistics?.digg_count || 0,
      commentCount: aweme.statistics?.comment_count || 0,
      shareCount: aweme.statistics?.share_count || 0,
      collectCount: aweme.statistics?.collect_count || 0
    }
  };
}

/**
 * High-level parser: handles share text, shortened links, direct URLs
 */
async function parseDouyin(input) {
  let targetUrl = extractDouyinUrl(input);
  if (!targetUrl) {
    // Check if user entered raw ID
    if (/^\d{15,22}$/.test(input.trim())) {
      return await fetchDouyinDetail(input.trim());
    }
    throw new Error('ไม่พบลิงก์ Douyin (Please provide a valid Douyin URL or share text)');
  }

  // Resolve shortened v.douyin.com redirects
  if (targetUrl.includes('v.douyin.com')) {
    targetUrl = await resolveDouyinRedirect(targetUrl);
  }

  const awemeId = parseAwemeId(targetUrl);
  if (!awemeId) {
    throw new Error('ไม่สามารถดึง Video ID จากลิงก์ Douyin ได้');
  }

  return await fetchDouyinDetail(awemeId);
}

module.exports = {
  extractDouyinUrl,
  resolveDouyinRedirect,
  parseAwemeId,
  fetchDouyinDetail,
  parseDouyin
};
