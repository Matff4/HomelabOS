'use strict';
// A single private channel per sandbox. The parent chooses the plugin ID.
window.portal = (() => {
    let next = 0;
    const pending = new Map();
    const ready = new Promise(resolve => {
        function init(e) {
            if (e.source !== parent || !e.ports[0] || e.data?.type !== 'portal') return;
            window.removeEventListener('message',init);
            const port = e.ports[0];
            port.onmessage = ({data}) => {
                if(data.stream){
                    window.dispatchEvent(new CustomEvent('portal-frame',{detail:data.stream}));
                    return;
                }
                if (data.theme) {
                    const root = document.documentElement;
                    root.classList.toggle('light',data.theme.light);
                    root.style.setProperty('--accent',data.theme.accent);
                    return;
                }
                const req = pending.get(data.id);
                if (!req) return;
                pending.delete(data.id);
                if (data.error) req.reject(Error(data.error));
                else req.resolve(data.body);
            };
            new ResizeObserver(()=>port.postMessage({height:document.body.scrollHeight})).observe(document.body);
            resolve(port);
        }
        window.addEventListener('message',init);
    });
    window.portalStream = async data => (await ready).postMessage(data);
    return async (route,method='GET',body) => {
        const port = await ready;
        const id = ++next;
        return new Promise((resolve,reject) => {
            pending.set(id,{resolve,reject});
            port.postMessage({id,route,method,body});
        });
    };
})();
