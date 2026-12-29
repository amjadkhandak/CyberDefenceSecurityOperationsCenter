import express from 'express';
import { authenticateToken } from '../middleware/auth.js';
import { logSecurityEvent } from '../services/loggingService.js';

const router = express.Router();

const ipCache = new Map();
const CACHE_TTL = 24 * 60 * 60 * 1000;

// Demo/testing override (real geolocation database mein 223.123.20.218 Lahore dikhata hai)
const DEMO_IP_OVERRIDES = {
    '223.123.20.218': {
        city: 'Bahawalpur',
        region: 'Punjab',
        region_code: 'PB',
        country: 'Pakistan',
        country_code: 'PK',
        latitude: 29.3956,
        longitude: 71.6836,
        postal: '63100',
        timezone: 'Asia/Karachi'
    }
};

const delay = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const geocodeCache = new Map();

async function geocodeCity(city, country, countryCode, postalCode = null) {
    const cacheKey = postalCode
        ? `${postalCode}-${countryCode}`.toLowerCase()
        : `${city}-${countryCode}`.toLowerCase();

    if (geocodeCache.has(cacheKey)) return geocodeCache.get(cacheKey);

    try {
        const query = encodeURIComponent(postalCode ? `${postalCode}, ${city}, ${country}` : `${city}, ${country}`);
        const res = await fetch(
            `https://nominatim.openstreetmap.org/search?q=${query}&format=json&limit=1`,
            { headers: { 'User-Agent': 'USOD-IPTracer/1.0' } }
        );
        if (res.ok) {
            const results = await res.json();
            if (results.length > 0) {
                const coords = {
                    latitude: parseFloat(results[0].lat),
                    longitude: parseFloat(results[0].lon),
                    precision: postalCode ? 'postal' : 'city'
                };
                geocodeCache.set(cacheKey, coords);
                return coords;
            }
        }
    } catch (e) {
        console.log('Geocoding failed:', e.message);
    }
    return null;
}

async function fetchFromProviders(ip) {
    // 1. ip-api.com
    try {
        const res = await fetch(`http://ip-api.com/json/${ip}?fields=status,message,country,countryCode,region,regionName,city,zip,lat,lon,timezone,isp,org,as`);
        if (res.ok) {
            const d = await res.json();
            if (d.status === 'success') {
                return {
                    source: 'ip-api',
                    city: d.city || 'Unknown',
                    region: d.regionName || 'Unknown',
                    region_code: d.region || '',
                    country: d.country || 'Unknown',
                    country_code: d.countryCode || '',
                    latitude: d.lat || 0,
                    longitude: d.lon || 0,
                    timezone: d.timezone || 'Unknown',
                    isp: d.isp || 'Unknown',
                    asn: d.as || '',
                    postal: d.zip || '',
                    org: d.org || ''
                };
            }
        }
    } catch (_) {}

    // 2. ipwho.is fallback
    try {
        const res = await fetch(`https://ipwho.is/${ip}`);
        if (res.ok) {
            const d = await res.json();
            if (d.success) {
                return {
                    source: 'ipwho.is',
                    city: d.city || 'Unknown',
                    region: d.region || 'Unknown',
                    region_code: d.region_code || '',
                    country: d.country || 'Unknown',
                    country_code: d.country_code || '',
                    latitude: d.latitude || 0,
                    longitude: d.longitude || 0,
                    timezone: d.timezone?.id || 'Unknown',
                    isp: d.connection?.isp || 'Unknown',
                    asn: d.connection?.asn ? `AS${d.connection.asn}` : '',
                    postal: d.postal || '',
                    org: d.connection?.org || ''
                };
            }
        }
    } catch (_) {}

    throw new Error('All IP geolocation providers failed');
}

async function getIPLocation(ip, retryCount = 0, forceRefresh = false) {
    if (forceRefresh) {
        ipCache.delete(ip);
    } else {
        const cached = ipCache.get(ip);
        if (cached && (Date.now() - cached.timestamp) < CACHE_TTL) {
            return { ...cached.data, fromCache: true };
        }
    }

    const override = DEMO_IP_OVERRIDES[ip];

    try {
        let base = null;
        try {
            base = await fetchFromProviders(ip);
        } catch (providerError) {
            if (!override) throw providerError;
        }

        let latitude = override?.latitude ?? base?.latitude ?? 0;
        let longitude = override?.longitude ?? base?.longitude ?? 0;
        let geocoded = false;
        let precision = override ? 'override' : 'ip';

        const finalCity = override?.city ?? base?.city ?? 'Unknown';
        const finalRegion = override?.region ?? base?.region ?? 'Unknown';
        const finalCountry = override?.country ?? base?.country ?? 'Unknown';
        const finalCountryCode = override?.country_code ?? base?.country_code ?? '';

        if (!override && finalCity && finalCountry) {
            const coords = await geocodeCity(finalCity, finalCountry, finalCountryCode, base?.postal);
            if (coords) {
                latitude = coords.latitude;
                longitude = coords.longitude;
                geocoded = true;
                precision = coords.precision;
            }
        }

        const locationData = {
            ip,
            city: finalCity,
            region: finalRegion,
            region_code: override?.region_code ?? base?.region_code ?? '',
            country: finalCountry,
            country_code: finalCountryCode,
            latitude,
            longitude,
            timezone: override?.timezone ?? base?.timezone ?? 'Unknown',
            utc_offset: '',
            isp: base?.isp || 'Unknown',
            asn: base?.asn || '',
            postal: override?.postal ?? base?.postal ?? '',
            org: base?.org || '',
            source: override ? 'demo-override' : base.source,
            geocoded,
            precision
        };

        ipCache.set(ip, { data: locationData, timestamp: Date.now() });
        return { ...locationData, fromCache: false };
    } catch (error) {
        if (retryCount < 2) {
            await delay(2000);
            return getIPLocation(ip, retryCount + 1, forceRefresh);
        }
        throw new Error('Failed to trace IP address. Please try again.');
    }
}

function isValidIP(ip) {
    const ipv4 = /^(?:(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\.){3}(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)$/;
    const ipv6 = /^(?:[0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}$|^::(?:[0-9a-fA-F]{1,4}:){0,6}[0-9a-fA-F]{1,4}$|^(?:[0-9a-fA-F]{1,4}:){1,7}:$|^(?:[0-9a-fA-F]{1,4}:){0,6}::(?:[0-9a-fA-F]{1,4}:){0,5}[0-9a-fA-F]{1,4}$/;
    return ipv4.test(ip) || ipv6.test(ip);
}

router.get('/cache/stats', authenticateToken, (req, res) => {
    const now = Date.now();
    let validEntries = 0;
    let expiredEntries = 0;
    ipCache.forEach((v) => ((now - v.timestamp) < CACHE_TTL ? validEntries++ : expiredEntries++));
    res.json({
        success: true,
        stats: { totalEntries: ipCache.size, validEntries, expiredEntries, cacheTTLHours: 24 }
    });
});

router.post('/batch', authenticateToken, async (req, res) => {
    const { ips } = req.body;
    if (!Array.isArray(ips) || ips.length === 0 || ips.length > 10) {
        return res.status(400).json({ success: false, message: 'Provide 1 to 10 IP addresses' });
    }
    const results = await Promise.all(ips.map(async (ip) => {
        if (!isValidIP(ip)) return { ip, success: false, error: 'Invalid IP format' };
        try {
            return { ip, success: true, data: await getIPLocation(ip) };
        } catch (e) {
            return { ip, success: false, error: e.message };
        }
    }));
    res.json({ success: true, results });
});

router.get('/:ip', authenticateToken, async (req, res) => {
    const { ip } = req.params;
    const forceRefresh = req.query.refresh === 'true';
    if (!isValidIP(ip)) {
        return res.status(400).json({ success: false, message: 'Invalid IP address format' });
    }
    try {
        const locationData = await getIPLocation(ip, 0, forceRefresh);
        try {
            await logSecurityEvent(req.user.id, 'ip_trace', 'success', req, {
                tracedIP: ip,
                city: locationData.city,
                country: locationData.country,
                fromCache: locationData.fromCache
            });
        } catch (_) {}
        res.json({ success: true, data: locationData });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
});

export default router;