'use strict';

const fs = require('fs');
const fsp = require('fs').promises;
const path = require('path');

/**
 * Extract URL from text (e.g. copied share text from TikTok)
 */
function extractTikTokUrl(text) {
  if (!text) return null;
  const match = text.match(/https?:\/\/[^\s"'<>]+/);
  return match ? match[0] : null;
}

/**
 * Follow redirects for shortened TikTok URLs (vt.tiktok.com, vm.tiktok.com, tiktok.com/t/)
 */
async function resolveTikTokRedirect(rawUrl) {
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
 * Extract Video ID from TikTok URL
 */
function parseTikTokId(url) {
  if (!url) return null;
  if (/^\d{15,22}$/.test(url.trim())) {
    return url.trim();
  }

  const match = url.match(/\/video\/(\d+)/);
  if (match) return match[1];

  const photoMatch = url.match(/\/photo\/(\d+)/);
  if (photoMatch) return photoMatch[1];

  return null;
}

/**
 * Strategy 1: TikWM Public Engine (HD Watermark-Free)
 */
async function fetchViaTikwm(url) {
  const apiUrl = `https://www.tikwm.com/api/?url=${encodeURIComponent(url)}&hd=1`;
  const res = await fetch(apiUrl, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'
    },
    signal: AbortSignal.timeout(12000)
  });

  if (!res.ok) {
    throw new Error(`TikWM HTTP ${res.status}`);
  }

  const data = await res.json();
  if (data.code !== 0 || !data.data) {
    throw new Error(data.msg || 'TikWM failed to resolve');
  }

  const d = data.data;
  const isImages = Array.isArray(d.images) && d.images.length > 0;

  return {
    id: d.id,
    type: isImages ? 'image' : 'video',
    title: (d.title || 'tiktok_video').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim(),
    rawTitle: d.title || '',
    author: {
      name: d.author?.nickname || 'Unknown',
      username: d.author?.unique_id || '',
      avatar: d.author?.avatar || ''
    },
    cover: d.cover || d.origin_cover || '',
    duration: d.duration || 0,
    playUrl: d.hdplay || d.play || '',
    musicUrl: d.music || '',
    musicTitle: d.music_info?.title || '',
    images: d.images || [],
    stats: {
      diggCount: d.digg_count || 0,
      commentCount: d.comment_count || 0,
      shareCount: d.share_count || 0,
      playCount: d.play_count || 0
    }
  };
}

/**
 * Strategy 2: LoveTik Fallback Engine
 */
async function fetchViaLoveTik(url) {
  const res = await fetch('https://lovetik.com/api/ajax/search', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
    },
    body: `query=${encodeURIComponent(url)}`,
    signal: AbortSignal.timeout(12000)
  });

  if (!res.ok) throw new Error(`LoveTik HTTP ${res.status}`);

  const data = await res.json();
  if (data.status !== 'ok' && !data.links) {
    throw new Error(data.mess || 'LoveTik search failed');
  }

  const videoLink = data.links?.find(l => l.t && l.t.includes('MP4') && !l.t.includes('Watermark')) || data.links?.[0];
  const audioLink = data.links?.find(l => l.t && l.t.includes('MP3'));

  return {
    id: data.vid || '',
    type: 'video',
    title: (data.desc || 'tiktok_video').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim(),
    rawTitle: data.desc || '',
    author: {
      name: data.author || 'Unknown',
      username: data.uploader || '',
      avatar: data.cover || ''
    },
    cover: data.cover || '',
    duration: 0,
    playUrl: videoLink ? videoLink.a : '',
    musicUrl: audioLink ? audioLink.a : '',
    musicTitle: '',
    images: [],
    stats: {}
  };
}

/**
 * Main TikTok parsing function with multi-engine fallback
 */
async function parseTikTok(input) {
  let targetUrl = extractTikTokUrl(input);
  if (!targetUrl) {
    if (/^\d{15,22}$/.test(input.trim())) {
      targetUrl = `https://www.tiktok.com/@user/video/${input.trim()}`;
    } else {
      throw new Error('ไม่พบลิงก์ TikTok (Please provide a valid TikTok URL or share text)');
    }
  }

  // Resolve shortened links
  if (targetUrl.includes('vt.tiktok.com') || targetUrl.includes('vm.tiktok.com') || targetUrl.includes('/t/')) {
    targetUrl = await resolveTikTokRedirect(targetUrl);
  }

  let lastErr = null;

  // Try Strategy 1: TikWM
  try {
    return await fetchViaTikwm(targetUrl);
  } catch (err) {
    lastErr = err;
  }

  // Try Strategy 2: LoveTik
  try {
    return await fetchViaLoveTik(targetUrl);
  } catch (err) {
    lastErr = err;
  }

  throw lastErr || new Error('ไม่สามารถดึงข้อมูลวิดีโอจาก TikTok ได้');
}

module.exports = {
  extractTikTokUrl,
  resolveTikTokRedirect,
  parseTikTokId,
  parseTikTok
};
