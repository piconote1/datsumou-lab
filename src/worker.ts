import handler, { createScheduledHandler, PluginBridge } from "@emdash-cms/cloudflare/worker";

export { PluginBridge };

// http でアクセスされたら、https へ恒久的に転送する（2026-11-14 SEO対応）。
// 転送がないと、http と https の2つの URL が同じ内容で表示される。
// ローカル確認（localhost など）では転送しない。
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\]|.*\.local)$/i;

// 旧サイトの URL は 410（完全に削除済み）を返す（2026-12-03）。
// このドメインは、2011〜2021 に別の脱毛サイト（WordPress）、2023 に中国語の小説サイト（/xiaoshuo/ 等）が使っていた。
// Google はその URL を今も記録しており（例: /sitemap.xml の参照元が /xiaoshuo/〜/amp）、Googlebot も取りに来る。
// 404 より 410 のほうが「戻らない」ことが明確なので、記録を早く捨ててもらう狙い（効果の大きさは未確認）。
// 対象は Wayback Machine の記録（C:\AiProject\scratch\datsumou-lab-old-urls\）から、今のサイトで使っていないパスだけ。
// 今のサイトのパス（/posts /pages /category/今のカテゴリー /tag /search /brand /hero /_astro /_emdash 等）は含めない。
// 新しいページやカテゴリーを、下の名前で作るときは、ここから外すこと。
const OLD_SITE_TOP = new Set([
	// 2023 中国語の小説サイト
	"xiaoshuo", "read", "web", "paihangbang", "booklist", "bookcase", "%E9%9A%90%E7%A7%81%E6%94%BF%E7%AD%96",
	// 旧 WordPress（脱毛サイト）
	"admin", "wp-json", "wp-content", "wp-includes", "wp-admin", "wp-login.php", "xmlrpc.php", "wp-sitemap.xml",
	"salon", "knowledge", "parts", "question", "esthe-vs-medical", "taiken", "esthesalon", "relation", "vio", "self",
	"iryou", "choose", "real-voice", "beginner", "problem", "top", "cautions", "area", "index.html", "terms",
	"sitemap", "sample-page", "privacy-policy", "privacy", "piubello.html", "musee-pla.html", "musee-pla", "loader.js",
	"hygienina.html", "history", "ginza", "food", "follow", "feed", "emoreju", "emo", "e-laby.html", "datsumouki",
	"cream-2", "corporate", "copyright", "contact", "concept", "comments", "churu-hada", "brazilianwax.html", "author",
]);
// 旧 WordPress のカテゴリー（今のカテゴリー basic faq money region select visit とは重ならない）
const OLD_SITE_CATEGORY = new Set([
	"beginner", "cautions", "esthe-vs-medical", "esthesalon", "knowledge", "parts",
	"problem", "question", "relation", "self", "taiken", "vio",
]);
// 旧 WordPress のトップに付いていた問い合わせ（/?p=102 など）。今はトップがそのまま表示され、同じ内容の URL が増える。
// utm_ などの計測用の問い合わせは含めない。
const OLD_SITE_ROOT_PARAMS = ["p", "page_id", "cat", "attachment_id", "m", "q", "PHPSESSID"];
function isOldSiteUrl(pathname: string, params?: URLSearchParams): boolean {
	const seg = pathname.split("/").filter(Boolean);
	if (seg.length === 0) return !!params && OLD_SITE_ROOT_PARAMS.some((k) => params.has(k));
	if (OLD_SITE_TOP.has(seg[0])) return true;
	return seg[0] === "category" && seg.length >= 2 && OLD_SITE_CATEGORY.has(seg[1]);
}

export default {
	...handler,
	async fetch(request: Request, env: unknown, ctx: ExecutionContext): Promise<Response> {
		const url = new URL(request.url);
		if (url.protocol === "http:" && !LOCAL_HOST.test(url.hostname)) {
			url.protocol = "https:";
			// GET・HEAD は 301、それ以外は、方法を保つ 308
			const status = request.method === "GET" || request.method === "HEAD" ? 301 : 308;
			return Response.redirect(url.toString(), status);
		}
		// 旧サイトの URL は、転送せずに 410（上の OLD_SITE_TOP を参照）
		if ((request.method === "GET" || request.method === "HEAD") && isOldSiteUrl(url.pathname, url.searchParams)) {
			return new Response("Gone", {
				status: 410,
				headers: { "Content-Type": "text/plain; charset=utf-8", "X-Robots-Tag": "noindex" },
			});
		}
		// 末尾が「/」の URL（トップ・管理画面・API を除く）は、「/」なしの URL へ 301 で転送する（2026-11-20）。
		// 同じ内容が2つの URL で表示されるのを防ぐ。
		if (
			(request.method === "GET" || request.method === "HEAD") &&
			url.pathname.length > 1 &&
			url.pathname.endsWith("/") &&
			!url.pathname.startsWith("/_emdash/") &&
			!LOCAL_HOST.test(url.hostname)
		) {
			url.pathname = url.pathname.replace(/\/+$/, "") || "/";
			return Response.redirect(url.toString(), 301);
		}
		// 存在しない目次（EmDash 本体が、200 で「Collection not found」を返す）は、404 にする（2026-11-22）。実際の目次は /sitemap.xml。
		if (url.pathname === "/sitemap-index.xml") {
			return new Response("Not found", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
		}
		// 目次の別名 /sitemap-main.xml を、中で /sitemap.xml に振り替える（中身は同じ。2026-12-03）。
		// /sitemap.xml は、Google が旧サイト（2023年の中国語サイト）のページから見つけた URL として記録しており
		// （URL 検査の参照元が /xiaoshuo/〜/amp）、目次として送信しても「読み込まれたサイトマップ」が0件になる。
		// 記録のない URL で目次を出す。/sitemap.xml も Search Console に登録済みなので、そのまま残す。
		if (url.pathname === "/sitemap-main.xml") {
			url.pathname = "/sitemap.xml";
			request = new Request(url.toString(), request);
		}
		// 子サイトマップの別名を、中で /sitemap-posts.xml などに振り替える（中身は同じ）。
		// ・/sitemap-〜-v2.xml: 目次（/sitemap.xml）に載せている子（2026-12-03〜）。理由は sitemap.xml.ts を参照。
		// ・/sitemaps/〜.xml: 2026-11-29〜12-03 に目次に載せていた子。サブフォルダのため目次経由では検出 0 だった。
		//   2026-12-03 に Search Console へ直接登録したので、振り替えは残す（消すと登録済みのサイトマップが 404 になる）。
		const childSitemap =
			/^\/sitemap-(posts|pages|categories)-v2\.xml$/.exec(url.pathname) ??
			/^\/sitemaps\/(posts|pages|categories)\.xml$/.exec(url.pathname);
		if (childSitemap) {
			url.pathname = `/sitemap-${childSitemap[1]}.xml`;
			request = new Request(url.toString(), request);
		}
		const isPublicGetHtml =
			request.method === "GET" &&
			!LOCAL_HOST.test(url.hostname) &&
			!url.pathname.startsWith("/_emdash/") &&
			!url.pathname.startsWith("/search") &&
			!request.headers.get("cookie");
		const edgeCache = isPublicGetHtml ? (caches as unknown as { default: Cache }).default : null;
		const edgeCacheKey = isPublicGetHtml ? new Request(url.toString(), { method: "GET" }) : null;
		if (edgeCache && edgeCacheKey) {
			const cached = await edgeCache.match(edgeCacheKey);
			// 保存から5分を過ぎた古いHTMLは使わない（古いまま残り続けて、トップの変更が反映されなかったため）。
				const cachedAt = Number(cached?.headers.get("X-Edge-Cached-At") ?? 0);
				if (cached && cachedAt > 0 && Date.now() - cachedAt < 300_000) {
				const hitHeaders = new Headers(cached.headers);
				hitHeaders.set("Cache-Control", "public, max-age=0, s-maxage=300, stale-while-revalidate=86400");
				hitHeaders.set("X-Worker-Cache", "HIT");
				return new Response(cached.body, { status: cached.status, statusText: cached.statusText, headers: hitHeaders });
			}
		}
		const res = await (handler as { fetch: (r: Request, e: unknown, c: ExecutionContext) => Promise<Response> }).fetch(
			request,
			env,
			ctx,
		);
		// 画像の縮小（2026-11-21）。/_emdash/api/media/file/…?w=640 のように幅を指定されたら、Cloudflare の IMAGES で縮小して返す。
		// 記事の画像の srcset が、どの幅でも同じ大きなファイルを指していた問題を直すため。失敗したら、元の画像をそのまま返す。
		const IMAGES = (env as { IMAGES?: { input: (s: ReadableStream) => { transform: (o: object) => { output: (o: object) => Promise<{ response: () => Response }> } } } }).IMAGES;
		const wParam = Number(url.searchParams.get("w"));
		if (
			IMAGES &&
			request.method === "GET" &&
			url.pathname.startsWith("/_emdash/api/media/file/") &&
			res.status === 200 &&
			res.body &&
			Number.isFinite(wParam) &&
			wParam >= 100 &&
			wParam <= 2000
		) {
			const original = res.clone();
			try {
				const resized = (await IMAGES.input(res.body).transform({ width: Math.round(wParam) }).output({ format: "image/webp", quality: 78 })).response();
				const h = new Headers(resized.headers);
				h.set("Cache-Control", "public, max-age=31536000, immutable");
				h.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
				return new Response(resized.body, { status: 200, headers: h });
			} catch {
				return original;
			}
		}
		// ヘッダーの追加（2026-11-20）。本番（https）のときだけ。転送（3xx）と WebSocket には付けない。
		if (LOCAL_HOST.test(url.hostname) || res.status === 101 || (res.status >= 300 && res.status < 400)) return res;
		const headers = new Headers(res.headers);
		// HSTS: https だけで使うよう、ブラウザに記憶させる。サブドメインにも適用する（2026-11-21。使っているサブドメインは www のみで、https で動く）。
		headers.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
		// 画像などのメディアは、ファイル名（ID）が変わらない限り中身が変わらない。長く保存してよい。
		if (url.pathname.startsWith("/_emdash/api/media/file/") && res.status === 200) {
			headers.set("Cache-Control", "public, max-age=31536000, immutable");
		}
		// サイトマップ（記事・固定ページ）の更新日時から、ミリ秒を外す（2026-11-21）。EmDash 本体が出す形（….103Z）を、秒まで（…Z）にそろえる。
		if (/^\/sitemap-(posts|pages)\.xml$/.test(url.pathname) && request.method === "GET" && res.status === 200) {
			const xml = (await res.text()).replace(/(<lastmod>[^<]*?)\.\d{3}Z</g, "$1Z<");
			const h = new Headers(res.headers);
			h.delete("content-length");
			return new Response(xml, { status: 200, headers: h });
		}
		const isHtml = (res.headers.get("content-type") ?? "").includes("text/html");
		const isPublicPage = isHtml && (request.method === "GET" || request.method === "HEAD") && !url.pathname.startsWith("/_emdash/");
		if (isPublicPage) {
			// 公開ページの HTML（2026-11-21）。ログインしている人（Cookie あり）の画面は対象外。
			// ブラウザは毎回確認し、エッジ（Cloudflare）は60秒だけ保存してよい、という指定。記事を直したら、すぐ反映される。
			if (res.status === 200 && !request.headers.get("cookie") && !headers.has("cache-control")) {
				headers.set("Cache-Control", "public, max-age=0, s-maxage=300, stale-while-revalidate=86400");
			}
			// CSP は、まず「報告だけ」の形で付ける（表示は止めない）。違反があればブラウザのコンソールに出るので、後で本番の形にできる。
			headers.set(
				"Content-Security-Policy-Report-Only",
				"default-src 'self'; script-src 'self' 'unsafe-inline' https://www.googletagmanager.com https://static.cloudflareinsights.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; font-src 'self' data:; connect-src 'self' https://www.google-analytics.com https://*.google-analytics.com https://*.analytics.google.com https://www.googletagmanager.com https://cloudflareinsights.com; frame-src https://www.google.com; base-uri 'self'; form-action 'self'; object-src 'none'",
			);
		}
		const out = new Response(res.body, { status: res.status, statusText: res.statusText, headers });
		// 記事（/posts/…）の構造化データ（BlogPosting）の、出版者と著者を、サイトの組織情報（#organization）に結びつける（2026-11-21）。
		// EmDash の本体は、出版者を名前だけ、著者を人物の形で出す。ここで、組織情報（ロゴつき）を指す形に書き換える。
		if (isPublicPage && res.status === 200) {
			const orgId = `${url.origin}/#organization`;
			const websiteId = `${url.origin}/#website`;
			const isPost = url.pathname.startsWith("/posts/");
			let buf = "";
			const rewriter = new HTMLRewriter();
			rewriter.on("input.emdash-live-search-input", {
				element(el) {
					if (!el.getAttribute("aria-label")) {
						el.setAttribute("aria-label", "サイト内を検索");
					}
				},
			});
			rewriter.on('script[type="application/ld+json"]', {
				text(chunk) {
					buf += chunk.text;
					if (!chunk.lastInTextNode) {
						chunk.remove();
						return;
					}
					let outText = buf;
					try {
						const j = JSON.parse(buf);
						if (j && j["@type"] === "WebSite") {
							j.url = `${url.origin}/`;
							j.inLanguage = "ja";
							j.publisher = { "@id": orgId };
							j.potentialAction = {
								"@type": "SearchAction",
								target: `${url.origin}/search?q={search_term_string}`,
								"query-input": "required name=search_term_string",
							};
							outText = JSON.stringify(j).replace(/</g, "\\u003c");
						} else if (isPost && j && j["@type"] === "BlogPosting") {
							j.author = { "@type": "Organization", "@id": orgId, name: j.author?.name ?? "脱毛研究室" };
							j.publisher = { "@id": orgId };
							j.isPartOf = { "@id": websiteId };
							j.inLanguage = "ja";
							outText = JSON.stringify(j).replace(/</g, "\\u003c");
						}
					} catch {
						// 解析できなければ、元のまま出す
					}
					buf = "";
					chunk.replace(outText, { html: true });
				},
			});
			// 画像の srcset（どの幅でも同じファイルを指していた）を、幅ごとに縮小した画像（?w=幅）を指すよう書き換える。
			// EmDash 本体は、srcset を出したり出さなかったりする（安定しない）ため、
			// srcset がない画像（記事の画像・サムネイル）には、こちらで、幅ごとの縮小版を指す srcset を付ける。
			rewriter.on("img", {
				element(el) {
					const src0 = el.getAttribute("src") ?? "";
					if (
						(src0.includes("01M84B4RJ0AY1GNY24TSYR3A1E") || src0.includes("01M84B74DWJZ83Z1J4S9NQPT2C")) &&
						el.getAttribute("width") === "112" &&
						el.getAttribute("height") === "27"
					) {
						el.setAttribute("height", "34");
					}
					const MEDIA = "/_emdash/api/media/file/";
					const srcset = el.getAttribute("srcset");
					if (!srcset) {
						const src = el.getAttribute("src");
						const natural = Number(el.getAttribute("width")) || 0;
						if (!src || !el.getAttribute("sizes") || natural < 700) return;
						let path = "";
						try {
							const parsed = new URL(src, url.origin);
							if (parsed.origin !== url.origin || !parsed.pathname.startsWith(MEDIA) || parsed.search) return;
							path = parsed.pathname;
						} catch {
							return;
						}
						const widths = [320, 480, 640, 800, 960, 1280].filter((w) => w < natural);
						el.setAttribute("srcset", [...widths.map((w) => `${path}?w=${w} ${w}w`), `${path} ${natural}w`].join(", "));
						return;
					}
					const parts = srcset.split(",").map((p) => p.trim()).filter(Boolean);
					let basePath = "";
					const next = parts.map((p) => {
						const m = p.match(/^(\S+)\s+(\d+)w$/);
						if (!m) return p;
						const [, u, w] = m;
						const width = Number(w);
						let path = u;
						try {
							const parsed = new URL(u, url.origin);
							if (parsed.origin !== url.origin || !parsed.pathname.startsWith(MEDIA)) return p;
							path = `${parsed.pathname}`;
							basePath = path;
						} catch {
							return p;
						}
						// 元の画像より大きい幅は、元のファイルのまま。それより小さい幅は縮小する。
						const natural = Number(el.getAttribute("width")) || 1600;
						return width < natural ? `${path}?w=${width} ${width}w` : `${path} ${width}w`;
					});
					// 本体の srcset は、最小が 640 幅。カードなど小さく表示する画像のため、320・480 幅も足す。
					const natural0 = Number(el.getAttribute("width")) || 1600;
					const extra = basePath && natural0 > 480 && !next.some((x) => /\?w=(320|480) /.test(x)) ? [`${basePath}?w=320 320w`, `${basePath}?w=480 480w`] : [];
					el.setAttribute("srcset", [...extra, ...next].join(", "));
				},
			});
			const transformed = rewriter.transform(out);
			if (edgeCache && edgeCacheKey && !headers.has("set-cookie")) {
				const ch = new Headers(transformed.headers);
				ch.set("Cache-Control", "public, max-age=300");
				ch.set("X-Edge-Cached-At", String(Date.now()));
				const forCache = new Response(transformed.clone().body, {
					status: transformed.status,
					statusText: transformed.statusText,
					headers: ch,
				});
				ctx.waitUntil(edgeCache.put(edgeCacheKey, forCache));
			}
			return transformed;
		}
		return out;
	},
	scheduled: createScheduledHandler(),
} satisfies ExportedHandler;
