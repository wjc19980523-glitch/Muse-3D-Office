// 仅接收系统通知，不拦截页面或接口请求，也不缓存任何会话和数据。
const names = new Map([
  ['disk','服务器磁盘'], ['memory','服务器内存'], ['storage','中转存储'], ['metrics','监测指标']
]);

// Only the protocol's fixed event and role names can reach a lock screen.
const taskRoles=new Map([['gpt','GPT'],['gemini','Gemini'],['codex','Codex'],['workbuddy','WorkBuddy']]);
function taskText(d){
  if(d?.kind!=='task')return '';
  const role=taskRoles.get(d.employee),from=taskRoles.get(d.from);
  switch(d.event){
    case 'start':return role?'电脑已接单，首位员工为 '+role+'。':'电脑已接单。';
    case 'handoff':return role&&from?from+' 已将前稿交给 '+role+'。':'下一位员工已接手。';
    case 'return':return 'Gemini 已退回初稿，GPT 正在修订。';
    case 'done':return '任务已完成，点开工作看板查看成果。';
    case 'failed':return '任务未能完成，请核对原单，勿重复提交。';
    case 'uncertain':return '任务状态待核对，请查看原单，勿重复提交。';
    default:return '';
  }
}
function message(data) {
  if (data?.kind === 'test') return '测试通知 · 数茧资源提醒已送达。';
  if (data?.kind === 'recovery') return '资源预警已恢复。';
  if (data?.kind === 'alert') {
    const categories = Array.isArray(data.categories) ? data.categories : [];
    const labels = [...names].filter(([key]) => categories.includes(key)).map(([, label]) => label);
    return labels.length ? '资源预警 · ' + labels.join('、') : '资源预警，请打开资源中心查看。';
  }
  return '请打开资源中心查看通知。';
}

self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('push', event => {
  let data;
  try { data = event.data?.json(); } catch { /* 非法载荷只展示固定提示。 */ }
  event.waitUntil((async () => {
    const task=taskText(data);
    await self.registration.showNotification(task?'数茧 · AI 办公室':'数茧 · 资源中心', {
      body:task||message(data),icon:'/resources/iphone.png',...(task?{data:{office:true}}:{})
    });
    // 回执只表示系统接受了展示请求，不表示本人已阅读。不补发，不携带登录凭据。
    if (data?.kind !== 'test' || typeof data.ack !== 'string' || !/^[a-f0-9]{32}$/.test(data.ack)) return;
    try {
      await fetch('/api/resources/push-receipt', {
        method: 'POST', credentials: 'omit', mode: 'same-origin', redirect: 'error', cache: 'no-store',
        headers: {'X-Resource-Panel':'1','Content-Type':'application/json'},
        body: JSON.stringify({ack:data.ack})
      });
    } catch { /* 回执失败时不重复通知。 */ }
  })());
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil(self.clients.openWindow(event.notification.data?.office===true?'/#pickup':'/resources/'));
});
