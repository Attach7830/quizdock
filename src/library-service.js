import {recordLeagueGame} from './league-game.js';
import {ExpeditionService,cleanHangar} from './expedition-service.js';
import {ownedEquipment} from '../public/js/item-catalog.js';
import {startTeacherGoogleLogin, readTeacherGoogleAttempt, finishTeacherGoogleLogin, teacherGoogleConfigured} from './teacher-google-login.js';
import {verifyGoogleCredential} from './google-auth.js';
import {DataTools,flushPrivacyJobs,runRetentionPolicies} from './data-tools.js';
import {RELEASE} from './release.js';
import {StudyRewards} from './study-rewards.js';
import {LeagueService} from './league-service.js';
import {compileQuestions,CARD_CATEGORIES} from '../public/js/list-model.js';
import {AcademyService} from './academy-domain.js';
import {RoundRepository} from './round-repository.js';
import {DurableObject} from 'cloudflare:workers';
import {LibraryError,ensure,uid,hash,teacherEmails,cleanEmail,randomCode,codeDigest,constantEqual,ListRepository,publicList} from './library-domain.js';
const HOUR=3600000,DAY=24*HOUR;
const json=(data,status=200,headers={})=>new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff',...headers}});
const cookie=value=>`__Host-quizdock-library=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${value?604800:0}`;
export class TeacherLibrary extends DurableObject {
  constructor(ctx,env){super(ctx,env);this.store=ctx.storage;this.config=env;}
  ready(){return !!(this.config.RESEND_API_KEY && this.config.EMAIL_FROM && teacherEmails(this.config).length);}
  async fetch(request){
    try{
      const message=await request.json();
      // Reject missing/replayed browser challenges and enforce a separate teacher
      // attempt limit before doing Google network/cryptography work.
      if(message.action==='google-signin'){
        const denied=await this.store.transaction(async store=>{
          const service=Object.create(this);service.store=store;
          try{
            await service.rate('teacher-google-verify:'+await hash(message.ip||'unknown'),60,600000);
            await readTeacherGoogleAttempt(service,message.payload||{});
            return null;
          }catch(e){if(e instanceof LibraryError)return json({error:e.message},e.status);throw e;}
        });
        if(denied){await this.ensureAlarm();return denied;}
      }
      // Google network/cryptography work stays outside the storage transaction.
      const googleIdentity=['academy:google-signin','google-signin'].includes(message.action)?await verifyGoogleCredential(message.payload?.credential,this.config.GOOGLE_CLIENT_ID):null;
      const result=await this.store.transaction(async store=>{
        const service=Object.create(this);service.store=store;
        try{return await service.route(message,googleIdentity);}catch(e){if(e instanceof LibraryError&&!message.action.startsWith('data:'))return json({error:e.message},e.status);throw e;}
      });
      if(['google-start','google-signin','login-request','login-verify','academy:login-request','academy:login-verify','academy:google-start','academy:google-signin'].includes(message.action)||message.action.startsWith('data:'))await this.ensureAlarm();
      if(['data:delete-student','data:delete-account'].includes(message.action))await flushPrivacyJobs(this.store,this.config);
      if(result instanceof Response)return result;
      // External delivery is outside the storage transaction; retries use a stable idempotency key.
      let sent;try{sent=await fetch('https://api.resend.com/emails',{method:'POST',headers:{'Authorization':`Bearer ${this.config.RESEND_API_KEY}`,'Content-Type':'application/json','Idempotency-Key':result.challenge},body:JSON.stringify(result.mail),signal:AbortSignal.timeout(8000)});}catch{sent=null;}
      if(!sent?.ok){await this.store.transaction(async s=>{const pending=await s.get(result.key);if(pending?.challenge===result.challenge)await s.delete(result.key);});throw new LibraryError('Email could not be sent. Check the sender and email-service configuration.',503);}
      return json({challenge:result.challenge,message:'Check your email for a six-digit sign-in code.'});
    }catch(e){if(!(e instanceof LibraryError))console.error(JSON.stringify({event:'quizdock_error',component:'accounts',release:RELEASE,code:'INTERNAL_ERROR'}));return json({error:e instanceof LibraryError?e.message:'The library could not complete this request. Please retry.'},e instanceof LibraryError?e.status:500);}
  }
  async rate(key,max,period=HOUR){const now=Date.now(),k='rate:'+key,prior=await this.store.get(k),r=prior?.expiresAt>now?prior:{count:0,expiresAt:now+period};ensure(r.count<max,`Too many attempts. Try again in ${Math.max(1,Math.ceil((r.expiresAt-now)/60000))} minutes.`,429);r.count++;await this.store.put(k,r);}
  async recoverSendLockoutOnce(owner,ipHash){
    const marker=`migration:email-setup-recovery-2026-11-13:${owner}`;
    if(await this.store.get(marker))return;
    await this.store.delete(['rate:email:'+owner,'rate:ip:'+ipHash]);await this.store.put(marker,{appliedAt:Date.now()});
  }
  async identity(token,required=true){
    const session=token?await this.store.get('session:'+await hash(token)):null;
    const user=session?.expiresAt>Date.now()&&teacherEmails(this.config).includes(session.email)?{id:session.owner,email:session.email,role:'teacher'}:null;
    if(required)ensure(user,'Sign in to the teacher library first.',401);return user;
  }
  async route({action,payload:p={},token='',ip='unknown'},googleIdentity=null){
    const now=Date.now();
    if(action==='google-start')return startTeacherGoogleLogin(this,ip);
    if(action==='google-signin')return finishTeacherGoogleLogin(this,p,googleIdentity);
    if(action.startsWith('data:'))return json(await new DataTools(this.store,this.config,new AcademyService(this.store,this.config)).route(action.slice(5),p,token));
    if(action==='record-round'){
      const result=await new RoundRepository(this.store,p.owner).upsert(p.report);
      if(p.league&&!result.deleted)await recordLeagueGame(this.store,p.league,p.owner,p.report);
      if(p.report.status==='finished'&&p.outcome&&!result.deleted)await new AcademyService(this.store,this.config).recordOutcome(p.outcome,p.owner,{leagueTracked:!!p.league});
      const passports=p.report.status==='finished'&&!result.deleted?await new ExpeditionService(this.store,new AcademyService(this.store,this.config)).record(p.expedition,p.owner,p.report):{};return json(Object.keys(passports).length?{...result,passports}:result);
    }
    if(action.startsWith('academy:'))return new AcademyService(this.store,this.config).route(action.slice(8),p,token,ip,googleIdentity);
    if(action==='solo-game-source'){
      const svc=new AcademyService(this.store,this.config),user=await svc.identity(token);ensure(user.role==='student','Use a student account for solo games.',403);const course=await svc.course(p.classId,user),deck=await this.store.get(`shared:${course.id}:${p.listId}`);ensure(deck&&!deck.hiddenAt,'This list is not shared with your class.',404);ensure(['treasure','fishing','battle','factory','rally','keep','word'].includes(p.mode),'Choose a solo-compatible game.');const category=p.category||'all';ensure(category==='all'||CARD_CATEGORIES.includes(category),'Choose a valid category.');const cards=deck.cards.filter(c=>category==='all'||c.category===category);ensure(cards.length,'No cards in this category.');await svc.rate('solo-game:'+user.id,30);return json({title:deck.title,questions:compileQuestions({title:deck.title,cards},{typedOnly:p.mode==='word'}),solo:{accountId:user.id,classId:course.id,listId:deck.listId,ownerId:course.ownerId,timezone:course.timezone},identity:{accountId:user.id,name:user.name,email:user.email,skin:user.skin,equipment:ownedEquipment(user),hangar:cleanHangar(user.hangar),passport:await new ExpeditionService(this.store,svc).passport(course.id,user.id)}});
    }
    if(action==='record-solo-round'){
      const svc=new AcademyService(this.store,this.config),s=p.solo,r=p.report;ensure(s&&r&&typeof r.id==='string'&&/^[a-zA-Z0-9_-]{8,100}$/.test(r.id),'Invalid solo report.');const course=await this.store.get('class:'+s.classId),profile=await svc.profile(s.accountId),member=await svc.enrollment(s.accountId,s.classId);const erased=await this.store.get(`data:erased-account:${s.accountId}`),erasedMember=await this.store.get(`data:erased-member:${s.classId}:${s.accountId}`);if(!course||course.archived||course.ownerId!==s.ownerId||!member?.active||!profile||profile.disabled||r.startedAt<(profile.createdAt||0)||r.startedAt<=(erased?.at||0)||r.startedAt<=(erasedMember?.at||0))return json({skipped:true});
      const key=`study-game:${s.classId}:${s.accountId}:${r.id}`,prior=await this.store.get(key),total=r.mode==='word'?r.cards.reduce((n,c)=>n+c.typedAttempts,0):0;
      ensure(Number.isSafeInteger(total)&&total>=0&&total<=10000,'Invalid solo typed count.');
      const activity={...prior,classId:s.classId,userId:s.accountId,total:Math.max(total,prior?.total||0),updatedAt:Date.now()};
      if(!prior||total>prior.total){await new StudyRewards(this.store).credit(course,s.accountId,total-(prior?.total||0));await this.store.put(key,activity);}
      if(p.league&&!prior?.leagueSettled)await recordLeagueGame(this.store,p.league,s.ownerId,r);
      if(r.status==='finished'&&!prior?.leagueSettled){
        const correct=r.cards.reduce((n,c)=>n+c.correct,0);
        if(!p.league)await new LeagueService(this.store).credit(course,s.accountId,correct,r.finishedAt);
        activity.leagueSettled=true;activity.leagueFinishedAt=r.finishedAt;await this.store.put(key,activity);
      }
      const passports=r.status==='finished'?await new ExpeditionService(this.store,svc).record(p.expedition,s.ownerId,r):{};
      return json(Object.keys(passports).length?{ok:true,passports}:{ok:true});
    }
    if(action==='authorize-class-game'){
      const svc=new AcademyService(this.store,this.config),user=await svc.identity(token);svc.teacher(user);
      const course=p.classId?await svc.course(p.classId,user,true):null;
      return json({owner:user.id,classId:course?.id||null,timezone:course?.timezone||null});
    }
    if(action==='authorize-join'){
      const svc=new AcademyService(this.store,this.config);let user;
      try{user=await svc.identity(token);}catch(e){if(!p.classId&&!token)return json({identity:null});throw e;}
      const m=p.classId?(await svc.course(p.classId,user),await svc.enrollment(user.id,p.classId)):null;
      ensure(!p.classId||m?.active,'Join this class as a student before entering its games.',403);
      return json({identity:{accountId:user.id,name:m?.name||user.name,email:user.email,skin:user.skin,equipment:ownedEquipment(user),hangar:cleanHangar(user.hangar),passport:p.classId?await new ExpeditionService(this.store,svc).passport(p.classId,user.id):null}});
    }
    if(action==='room-source'){
      const snapshot=await new ListRepository(this.store,p.owner).snapshot(p.id,p.revision);return json(snapshot);
    }
    if(action==='publish-class-room'){
      ensure(/^[a-f0-9]{64}$/.test(p.owner)&&/^\d{6}$/.test(p.pin),'Invalid room identity.',400);
      if(p.classId){const c=await this.store.get('class:'+p.classId);ensure(c&&c.ownerId===p.owner,'Invalid class owner.',403);
        const prior=await this.store.get('class-live:'+c.id);
        if(!p.solo&&(!prior||prior.pin===p.pin||p.createdAt>=prior.createdAt))await this.store.put('class-live:'+c.id,{pin:p.pin,mode:p.mode,status:p.status,title:p.title,roundNumber:p.roundNumber||0,allowLate:p.allowLate,createdAt:p.createdAt,expiresAt:p.expiresAt});
      }
      await this.store.put(`active-room:${p.owner}:${p.pin}`,{pin:p.pin,classId:p.classId||null,owner:p.owner,accountIds:p.accountIds||[],createdAt:p.createdAt,expiresAt:p.expiresAt});
      return json({ok:true});
    }
    if(action==='status')return json({configured:this.ready(),googleConfigured:teacherGoogleConfigured(this.config),user:await this.identity(token,false)});
    if(action==='login-request'){
      ensure(this.ready(),'Teacher sign-in is not configured. Add TEACHER_EMAILS, EMAIL_FROM and RESEND_API_KEY in Cloudflare.',503);
      const email=cleanEmail(p.email),owner=await hash(email),ipHash=await hash(ip),authorized=teacherEmails(this.config).includes(email);
      if(authorized)await this.recoverSendLockoutOnce(owner,ipHash);
      await this.rate('ip:'+ipHash,40);ensure(authorized,'This email is not authorized for the teacher library.',403);
      const key='code:'+owner,old=await this.store.get(key);ensure(!old||now-old.createdAt>=60000,'Wait one minute before requesting another code.',429);
      await this.rate('email:'+owner,5);await this.rate('all-email',100,DAY);
      const challenge=uid(),code=randomCode();await this.store.put(key,{email,owner,challenge,digest:await codeDigest(this.config.RESEND_API_KEY,challenge,code),tries:0,createdAt:now,expiresAt:now+600000});
      return {key,challenge,mail:{from:this.config.EMAIL_FROM,to:[email],subject:'Your Juegos TW teacher sign-in code',text:`Your Juegos TW code is ${code}. It expires in 10 minutes. Do not share this code. If you did not request it, ignore this message.`}};
    }
    if(action==='login-verify'){
      ensure(this.ready(),'Teacher sign-in is not configured.',503);
      const email=cleanEmail(p.email),owner=await hash(email);await this.rate('verify:'+await hash(ip),100,600000);
      const key='code:'+owner,c=await this.store.get(key);
      ensure(c&&c.expiresAt>now&&c.tries<6&&c.challenge===p.challenge&&teacherEmails(this.config).includes(email),'Code expired or invalid. Request a new code.',401);
      c.tries++;await this.store.put(key,c);
      ensure(/^\d{6}$/.test(String(p.code))&&constantEqual(await codeDigest(this.config.RESEND_API_KEY,c.challenge,String(p.code)),c.digest),'Incorrect code.',401);
      const session=uid()+uid();await this.store.put('session:'+await hash(session),{email,owner,issuedAt:now,expiresAt:now+7*DAY});await this.store.delete(key);
      return json({ok:true},200,{'set-cookie':cookie(session)});
    }
    if(action==='logout'){if(token)await this.store.delete('session:'+await hash(token));return json({ok:true},200,{'set-cookie':cookie('')});}
    const user=await this.identity(token),repository=new ListRepository(this.store,user.id);
    if(action==='authorize-game')return json({owner:user.id});
    if(action==='rounds')return json(await new RoundRepository(this.store,user.id).list(p.cursor||'',p.limit));
    if(action==='round')return json({report:await new RoundRepository(this.store,user.id).get(p.id)});
    if(action==='delete-round'){const r=await this.store.get(`round:${user.id}:${p.id}`);ensure(!r||r.status==='finished','Finish the round before deleting it.',409);return json(await new DataTools(this.store,this.config,new AcademyService(this.store,this.config)).eraseOutcome(user.id,p.id));}
    if(action==='lists')return json({lists:await repository.all()});
    if(action==='get')return json({list:publicList(await repository.get(p.id))});
    if(action==='save')return json({list:publicList(await repository.save(p))});
    if(action==='duplicate')return json({list:publicList(await repository.duplicate(p))});
    if(action==='delete')return json(await repository.remove(p.id,p.revision));
    if(action==='snapshot')return json(await repository.snapshot(p.id,p.revision));
    throw new LibraryError('Unknown library action.',404);
  }
  async ensureAlarm(){if(!(await this.store.getAlarm()))await this.store.setAlarm(Date.now()+HOUR);}
  async alarm(){
    let next=Infinity;const now=Date.now();
    for(const prefix of ['code:','student-code:','google-login:','google-teacher-login:','session:','rate:'])for(const [key,value]of await this.store.list({prefix})){
      if(value.expiresAt<=now)await this.store.delete(key);else next=Math.min(next,value.expiresAt);
    }
    for(const [key,value]of await this.store.list({prefix:'active-room:'}))if(value.expiresAt<=now)await this.store.delete(key);
    const pending=await flushPrivacyJobs(this.store,this.config);
    try{await runRetentionPolicies(this.store,this.config,store=>new AcademyService(store,this.config));}catch{console.error(JSON.stringify({event:'quizdock_error',component:'retention',release:RELEASE,code:'RETENTION_RETRY'}));}
    const policies=await this.store.list({prefix:'data:policy:'});
    if(pending)next=Math.min(next,now+60000);
    if([...policies.values()].some(p=>p.enabled))next=Math.min(next,now+DAY);
    if(Number.isFinite(next))await this.store.setAlarm(Math.max(now+60000,next));
  }
}
