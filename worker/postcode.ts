const orderFlowOrigin = "https://orderflow-korea-upgrade-staging.hhongcjun.workers.dev";

export default {
  fetch(request: Request) {
    if (request.method !== "GET" || new URL(request.url).pathname !== "/") {
      return new Response("Not found", { status: 404 });
    }
    return new Response(`<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>우편번호 찾기</title></head><body style="margin:0"><div id="postcode" style="height:100vh" role="region" aria-label="우편번호 검색"></div>
<script src="https://t1.kakaocdn.net/mapjsapi/bundle/postcode/prod/postcode.v2.js"></script>
<script>if(window.kakao?.Postcode){new kakao.Postcode({oncomplete(data){window.parent.postMessage({type:'orderflow-postcode',postal:data.zonecode,address:data.address},${JSON.stringify(orderFlowOrigin)})}}).embed(document.getElementById('postcode'),{autoClose:false})}else{document.getElementById('postcode').textContent='우편번호 검색을 열 수 없습니다. 주소를 직접 입력해 주세요.'}</script></body></html>`, {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Content-Security-Policy": `default-src 'none'; script-src 'unsafe-inline' https://t1.kakaocdn.net; style-src 'unsafe-inline'; frame-src https://postcode.map.kakao.com; frame-ancestors ${orderFlowOrigin}; base-uri 'none'; form-action 'none'`,
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff",
        "X-Robots-Tag": "noindex, nofollow",
      },
    });
  },
};
