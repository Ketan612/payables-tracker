import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
const cors={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, x-client-info, apikey, content-type","Access-Control-Allow-Methods":"POST, OPTIONS","Content-Type":"application/json"};
const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:cors});
const sha=async(s:string)=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s)))).map(b=>b.toString(16).padStart(2,"0")).join("");
import { parseSms, normalizeMerchantKey, isMerchantCandidate, buildParticularSuggestions, combineMerchantPurpose, hasCompleteDeterministicTransaction, canPostSmsTransaction, accountIdentifiersMatch } from "./sms-parser.js";
import { extractSmsWithAI } from "./ai-extractor.js";
Deno.serve(async req=>{
 if(req.method==="OPTIONS")return new Response("ok",{headers:cors});
 if(req.method!=="POST")return json({error:"POST only"},405);
 const url=Deno.env.get("SUPABASE_URL")!,service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
 const db=createClient(url,service,{auth:{persistSession:false}});
 const requestId=req.headers.get("cf-ray")||req.headers.get("x-request-id")||crypto.randomUUID();
 const logEvent=async(event:Record<string,unknown>)=>{try{await db.from("sms_capture_events").insert({request_id:requestId,...event})}catch(e){console.error("SMS event log failed",e)}};
 const path=new URL(req.url).pathname.split("/").pop();
 const body=await req.json().catch(()=>null);if(!body||typeof body!=="object"){if(path!=="dry-run")await logEvent({event_type:"capture",outcome:"invalid_request",http_status:400,detail:"JSON body required"});return json({error:"JSON body required"},400);}
 if(path==="register"||path==="rule"){
  const jwt=(req.headers.get("Authorization")||"").replace(/^Bearer\s+/i,"");
  const userClient=createClient(url,Deno.env.get("SUPABASE_ANON_KEY")!,{auth:{persistSession:false}});
  const {data:{user},error}=await userClient.auth.getUser(jwt);if(error||!user)return json({error:"Unauthorized"},401);
  if(path==="register"){const captureToken=String(body.token||"");if(captureToken.length<32)return json({error:"Token must be at least 32 characters"},400);const label=String(body.label||"iPhone Shortcut").slice(0,80);const {error:up}=await db.from("sms_capture_tokens").insert({user_id:user.id,token_hash:await sha(captureToken),label,is_active:true});if(up)return json({error:up.message},400);return json({ok:true});}
  const sender=String(body.sender||"").trim().slice(0,100),identifier=String(body.account_identifier||"").trim().toUpperCase().slice(0,40),account_id=String(body.account_id||"");
  if(!sender&&!identifier)return json({error:"sender or account_identifier required"},400);if(!account_id)return json({error:"account_id required"},400);
  const {data:acct}=await db.from("bank_accounts").select("id").eq("id",account_id).eq("user_id",user.id).single();if(!acct)return json({error:"Account not owned by user"},403);
  if(identifier){const {error:accountUpdateError}=await db.from("bank_accounts").update({account_identifier:identifier}).eq("id",account_id).eq("user_id",user.id);if(accountUpdateError)return json({error:"Could not save the registered account identifier: "+accountUpdateError.message},400);}
  const ruleSender=identifier?"__account__:"+identifier:sender;const {error:up}=await db.from("sms_capture_account_rules").upsert({user_id:user.id,sender:ruleSender,account_identifier:identifier||null,account_id},{onConflict:"user_id,sender"});if(up)return json({error:up.message},400);return json({ok:true});
 }
 if(!["capture","dry-run","particulars","pending-particulars","particulars-batch"].includes(path))return json({error:"Use /register, /rule, /capture, /dry-run, /particulars, /pending-particulars, or /particulars-batch"},404);
 const bearer=(req.headers.get("Authorization")||"").replace(/^Bearer\s+/i,"");if(!bearer){if(path!=="dry-run")await logEvent({event_type:"capture",outcome:"missing_token",http_status:401,detail:"Authorization token missing"});return json({error:"Missing capture token"},401);}
 const {data:token}=await db.from("sms_capture_tokens").select("user_id").eq("token_hash",await sha(bearer)).eq("is_active",true).single();if(!token){if(path!=="dry-run")await logEvent({event_type:"capture",outcome:"invalid_token",http_status:401,detail:"Token not found or revoked"});return json({error:"Invalid token"},401);}
 const userId=token.user_id;

 // Read-only AI test endpoint. It authenticates with the existing capture token,
 // invokes the same parser/model as /capture, and deliberately performs no DB writes.
 if(path==="dry-run"){
  const raw=String(body.message||"").trim();
  if(raw.length<5||raw.length>4000)return json({error:"Message length must be 5-4000 chars"},400);
  const deterministic=parseSms(raw);
  const aiRun=await extractSmsWithAI(raw,deterministic);
  const ai=aiRun.result;
  const parsed={...deterministic};
  let status=aiRun.enabled?(ai?"review":"failed"):"disabled";
  let conflict=false;
  let directionConfirmed=false;
  if(ai){
   const amountConflict=ai.amount!==null&&deterministic.amount!==null&&Math.abs(ai.amount-deterministic.amount)>0.01;
   const dateConflict=Boolean(ai.date&&deterministic.date&&ai.date!==deterministic.date);
   const accountConflict=Boolean(ai.account_identifier&&deterministic.account_identifier&&!accountIdentifiersMatch(ai.account_identifier,deterministic.account_identifier));
   const referenceConflict=Boolean(ai.reference_number&&deterministic.reference_number&&ai.reference_number!==deterministic.reference_number);
   conflict=Boolean(ai.direction_conflict||amountConflict||dateConflict||accountConflict||referenceConflict);
   if(ai.merchant)parsed.description=combineMerchantPurpose(ai.merchant,ai.purpose,parsed.description);
   if(conflict||ai.confidence<0.90||!ai.direction_confirmed){
    parsed.reason=conflict?"AI and deterministic extraction disagree; manual review required":!ai.direction_confirmed?"Credit/debit could not be independently confirmed; manual review required":"AI extraction confidence below posting threshold";
    if(ai.direction_conflict)parsed.direction=null;
   }else{
    status="success";
    directionConfirmed=true;
   }
  }else if(aiRun.enabled){
   // AI is enrichment only; deterministic facts remain usable when complete.
   status = hasCompleteDeterministicTransaction(deterministic) ? "fallback" : "failed";
  }
  // Resolve the account using the same precedence as /capture, without writing anything.
  const sender=String(body.sender||"").trim().slice(0,100);
  let accountId:string|null=null,matchedBy:string|null=null,accountMappingAmbiguous=false;
  let accountResolution="not_found";
  let matchingAccountCount=0;
  let matchedAccount:any=null;
  if(deterministic.account_identifier){
   const {data:rules,error:rulesError}=await db.from("sms_capture_account_rules")
    .select("account_id,account_identifier").eq("user_id",userId).not("account_identifier","is",null);
   if(rulesError)return json({error:"Account mapping lookup failed: "+rulesError.message},500);
   const matches=(rules||[]).filter((r:any)=>accountIdentifiersMatch(deterministic.account_identifier,r.account_identifier));
   const uniqueAccounts=[...new Set(matches.map((r:any)=>r.account_id))];
   matchingAccountCount=uniqueAccounts.length;
   if(uniqueAccounts.length===1){accountId=uniqueAccounts[0];matchedBy="account_identifier_digits";}
   else if(uniqueAccounts.length>1){accountMappingAmbiguous=true;accountResolution="ambiguous";}
  }
  if(!accountId&&!accountMappingAmbiguous&&sender){
   const {data:rule,error}=await db.from("sms_capture_account_rules").select("account_id")
    .eq("user_id",userId).eq("sender",sender).maybeSingle();
   if(error)return json({error:"Sender mapping lookup failed: "+error.message},500);
   if(rule?.account_id){accountId=rule.account_id;matchedBy="sender";}
  }
  if(!accountId&&!accountMappingAmbiguous){
   const {data:rule,error}=await db.from("sms_capture_account_rules").select("account_id")
    .eq("user_id",userId).eq("sender","__default__").maybeSingle();
   if(error)return json({error:"Default mapping lookup failed: "+error.message},500);
   if(rule?.account_id){accountId=rule.account_id;matchedBy="default";}
  }
  if(accountId){
   const {data:account,error}=await db.from("bank_accounts")
    .select("id,account_name,is_active").eq("id",accountId).eq("user_id",userId).maybeSingle();
   if(error)return json({error:"Account status lookup failed: "+error.message},500);
   if(account?.is_active){
    accountResolution="matched";
    matchedAccount={id:account.id,name:account.account_name};
   }else{
    accountResolution="inactive";
    accountMappingAmbiguous=true;
    accountId=null;
    matchedBy="inactive_account";
   }
  }
  return json({
   ok:true,mode:"dry_run",writes_performed:false,
   ai_configured:aiRun.enabled,ai_extraction_status:status,
   ai_confidence:ai?.confidence??null,ai_model:Deno.env.get("GEMINI_SMS_MODEL")||"gemini-3.5-flash-lite",
   deterministic:deterministic,ai:ai?{
    transaction_type:ai.transaction_type,direction:ai.direction,amount:ai.amount,
    date:ai.date,counterparty:ai.counterparty,merchant:ai.merchant,purpose:ai.purpose,
    account_identifier:ai.account_identifier,payment_method:ai.payment_method,
    reference_number:ai.reference_number,confidence:ai.confidence,
    direction_evidence:ai.direction_evidence,direction_conflict:ai.direction_conflict,
    direction_confirmed:ai.direction_confirmed
   }:null,
   final:parsed,direction_confirmed:directionConfirmed,conflict,
   account_resolution:accountResolution,account_match_count:matchingAccountCount,
   matched_by:matchedBy,matched_account:matchedAccount,
   account_manual_review_required:accountMappingAmbiguous,
   error:aiRun.error||null
  });
 }

 const saveParticulars=async(movementId:string,value:string)=>{
  const particulars=String(value||"").replace(/\s+/g," ").trim();
  if(!movementId)return {ok:false,error:"movement_id is required"};
  if(particulars.length<2||particulars.length>80||/^(other|skip for now)$/i.test(particulars))return {ok:false,error:"Enter a description between 2 and 80 characters"};
  const {data:movement,error:movementReadError}=await db.from("cash_movements")
   .select("id,user_id,description,particulars").eq("id",movementId).eq("user_id",userId).maybeSingle();
  if(movementReadError||!movement)return {ok:false,error:"Cash Book transaction not found"};
  if(String(movement.particulars||"").trim())return {ok:false,error:"Particulars are already saved. Existing value was preserved.",already_saved:true};
  const {data:saveResult,error:saveError}=await db.rpc("save_cashbook_particulars",{
   p_user_id:userId,p_movement_id:movementId,p_particulars:particulars
  });
  if(saveError)return {ok:false,error:"Could not save particulars. This item remains pending for retry."};
  if(!saveResult?.ok)return saveResult||{ok:false,error:"Save failed; refresh and retry"};
  const merchantName=isMerchantCandidate(movement.description)?String(movement.description).replace(/\s+/g," ").trim().slice(0,100):"";
  const merchantKey=normalizeMerchantKey(merchantName);
  let learned=false,learningWarning=null;
  if(merchantKey){
   const now=new Date().toISOString();
   const {data:existingRule,error:lookupError}=await db.from("cashbook_merchant_particulars")
    .select("id,usage_count,confirmed_count").eq("user_id",userId).eq("merchant_key",merchantKey).eq("particulars",particulars).maybeSingle();
   if(lookupError)learningWarning=lookupError.message;
   else if(existingRule){
    const {error:updateError}=await db.from("cashbook_merchant_particulars").update({
     merchant_name:merchantName,usage_count:Number(existingRule.usage_count||0)+1,
     confirmed_count:Number(existingRule.confirmed_count||0)+1,source:"manual",is_active:true,last_used_at:now,updated_at:now
    }).eq("id",existingRule.id).eq("user_id",userId);
    if(updateError)learningWarning=updateError.message;else learned=true;
   }else{
    const {error:insertError}=await db.from("cashbook_merchant_particulars").insert({
     user_id:userId,merchant_key:merchantKey,merchant_name:merchantName,particulars,
     usage_count:1,confirmed_count:1,source:"manual",is_active:true,last_used_at:now,updated_at:now
    });
    if(insertError)learningWarning=insertError.message;else learned=true;
   }
  }
  await logEvent({user_id:userId,event_type:"capture",outcome:"particulars_saved",detail:"Cash Book particulars saved atomically"});
  return {ok:true,movement_id:movementId,particulars,merchant:merchantName||null,learned,warning:learningWarning};
 };
 if(path==="pending-particulars"){
  const {data:movements,error:movementError}=await db.from("cash_movements")
   .select("id,movement_type,movement_date,direction,amount,description,reference_note,particulars,account_id,created_at")
   .eq("user_id",userId).or("particulars.is.null,particulars.eq.")
   .order("movement_date",{ascending:false}).order("created_at",{ascending:false}).limit(200);
  if(movementError)return json({error:"Could not load pending Cash Book particulars: "+movementError.message},500);
  const movementIds=(movements||[]).map((x:any)=>x.id);
  const {data:accounts,error:accountError}=await db.from("bank_accounts")
   .select("id,account_name,account_type").eq("user_id",userId).order("account_name");
  if(accountError)return json({error:"Could not load bank accounts: "+accountError.message},500);
  let inboxRows:any[]=[];
  if(movementIds.length){
   const {data,error}=await db.from("sms_capture_inbox")
    .select("id,movement_id,parsed_description,account_identifier,internal_reference,status")
    .eq("user_id",userId).in("movement_id",movementIds);
   if(error)return json({error:"Could not load linked SMS details: "+error.message},500);
   inboxRows=data||[];
  }
  const inboxByMovement=new Map<string,any[]>();
  for(const row of inboxRows){
   const linkedRows=inboxByMovement.get(row.movement_id)||[];
   linkedRows.push(row);
   inboxByMovement.set(row.movement_id,linkedRows);
  }
  const accountById=new Map((accounts||[]).map((account:any)=>[account.id,account]));
  const eligibleMovements=(movements||[]).filter((movement:any)=>{
   const linkedRows:any[]=inboxByMovement.get(movement.id)||[];
   return !linkedRows.length||linkedRows.some((row:any)=>row.status==="posted");
  });
  const accountOptions=(accounts||[]).map((account:any)=>({
   account_id:account.id,account_name:account.account_name,
   count:eligibleMovements.filter((movement:any)=>movement.account_id===account.id).length
  })).filter((account:any)=>account.count>0);
  const selectedAccount=String(body.account_id||"").trim();
  if(!selectedAccount){
   return json({ok:true,selection_required:true,accounts:accountOptions,
    all_count:eligibleMovements.length,
    count:accountOptions.reduce((total:number,account:any)=>total+account.count,0)});
  }
  if(selectedAccount!=="all"&&!(accounts||[]).some((account:any)=>account.id===selectedAccount)){
   return json({error:"Selected account was not found for this user"},400);
  }
  const items=[];
  for(const movement of eligibleMovements){
   if(selectedAccount!=="all"&&movement.account_id!==selectedAccount)continue;
   const linkedRows:any[]=inboxByMovement.get(movement.id)||[];
   // Cash Book manual/settlement movements have no inbox row and remain eligible.
   // SMS-linked movements were filtered to posted status before account selection.
   const linked:any=linkedRows.find((row:any)=>row.status==="posted")||linkedRows[0]||null;
   const account:any=accountById.get(movement.account_id);
   const merchantCandidate=String(linked?.parsed_description||movement.description||"").replace(/\s+/g," ").trim().slice(0,100);
   const merchant=isMerchantCandidate(merchantCandidate)?merchantCandidate:"Unknown merchant";
   const key=normalizeMerchantKey(isMerchantCandidate(merchant)?merchant:"");
   let saved:string[]=[];
   let autoAssigned=null,confidence=null;
   if(key){
    const {data:memory}=await db.from("cashbook_merchant_particulars").select("particulars,usage_count,confirmed_count,is_active")
     .eq("user_id",userId).eq("merchant_key",key).eq("is_active",true)
     .order("confirmed_count",{ascending:false}).order("last_used_at",{ascending:false}).limit(8);
    const confirmed=(memory||[]).filter((x:any)=>Number(x.confirmed_count||0)>0);
    saved=(memory||[]).map((x:any)=>x.particulars);
    const total=confirmed.reduce((n:number,x:any)=>n+Number(x.confirmed_count||0),0);
    const best=confirmed[0];confidence=best&&total?Number(best.confirmed_count)/total:null;
    if(best&&Number(best.confirmed_count)>=2&&confidence>=0.8){
     const label=String(best.particulars||"").trim();
     const {data:updated,error:updateError}=await db.rpc("save_cashbook_particulars",{
      p_user_id:userId,p_movement_id:movement.id,p_particulars:label,p_source:"automatic",p_confidence:confidence
     });
     if(!updateError&&updated?.ok)autoAssigned=label;
    }
   }
   if(autoAssigned)continue;
   items.push({
    movement_id:movement.id,inbox_id:linked?.id||null,status:linked?.status||"posted",
    movement_type:movement.movement_type,merchant,amount:movement.amount,direction:movement.direction,
    direction_label:movement.direction==="in"?"Credit":movement.direction==="out"?"Debit":"Unknown",
    date:movement.movement_date,account_id:movement.account_id,
    account_name:account?.account_name||"Unassigned account",
    account_identifier:linked?.account_identifier||null,
    internal_reference:linked?.internal_reference||null,
    auto_assigned:autoAssigned,confidence,suggested_particulars:buildParticularSuggestions(saved)
   });
  }
  return json({ok:true,count:items.length,items});
 }
 if(path==="particulars-batch"){
  const items=Array.isArray(body.items)?body.items:[];
  if(!items.length)return json({error:"items must contain at least one transaction"},400);
  if(items.length>100)return json({error:"A batch can contain at most 100 transactions"},400);
  const seen=new Set();
  const results=[];
  for(const item of items){
   const inboxId=String(item?.inbox_id||"").trim();
   if(!inboxId||seen.has(inboxId)){results.push({inbox_id:inboxId||null,ok:false,error:"Missing or duplicate inbox_id in batch"});continue;}
   seen.add(inboxId);
   const saved=await saveParticulars(String(item?.movement_id||"").trim(),String(item?.particulars||""));
   results.push({inbox_id:inboxId,...saved});
  }
  const succeeded=results.filter((x:any)=>x.ok).length;
  return json({ok:succeeded===results.length,succeeded,failed:results.length-succeeded,results});
 }
 if(path==="particulars"){
  const result=await saveParticulars(String(body.movement_id||"").trim(),String(body.particulars||""));
  return json(result,result.ok?200:400);
 }

 const raw=String(body.message||"").trim(),sender=String(body.sender||"").trim().slice(0,100);if(raw.length<5||raw.length>4000){await logEvent({user_id:userId,event_type:"capture",outcome:"invalid_message",sender,http_status:400,detail:"Message length must be 5-4000 chars"});return json({error:"Message length must be 5-4000 chars"},400);}
 const messageHash=await sha(sender+"|"+raw);
 let parsed=parseSms(raw);
 const aiRun=await extractSmsWithAI(raw,parsed);
 const ai=aiRun.result;
 const aiConfigured=aiRun.enabled;
 let aiExtractionStatus=aiConfigured?(ai?"review":"failed"):"disabled";
 let aiDirectionConfirmed=false;
 if(ai){
  const amountConflict=ai.amount!==null&&parsed.amount!==null&&Math.abs(ai.amount-parsed.amount)>0.01;
  const dateConflict=ai.date&&parsed.date&&ai.date!==parsed.date;
  const accountConflict=Boolean(ai.account_identifier&&parsed.account_identifier&&!accountIdentifiersMatch(ai.account_identifier,parsed.account_identifier));
  const referenceConflict=ai.reference_number&&parsed.reference_number&&ai.reference_number!==parsed.reference_number;
  const conflict=Boolean(ai.direction_conflict||amountConflict||dateConflict||accountConflict||referenceConflict);
  if(ai.merchant)parsed.description=combineMerchantPurpose(ai.merchant,ai.purpose,parsed.description);
  if(conflict||ai.confidence<0.90||!ai.direction_confirmed){
   parsed.reason=conflict?"AI and deterministic extraction disagree; manual review required":!ai.direction_confirmed?"Credit/debit could not be independently confirmed; manual review required":"AI extraction confidence below posting threshold";
   if(ai.direction_conflict)parsed.direction=null;
  }else{
   aiExtractionStatus="success";
   aiDirectionConfirmed=true;
  }
 }else if(aiConfigured){
  // AI is an enrichment layer, not a posting dependency. Complete deterministic
  // extraction can still be posted; unknown merchants remain in manual review.
  aiExtractionStatus = "fallback";
 }
 const aiMetadata={...(ai||{}),provider:"google_gemini",model:Deno.env.get("GEMINI_SMS_MODEL")||"gemini-3.5-flash-lite",error:aiRun.error||null};const {data:existing}=await db.from("sms_capture_inbox").select("id,status,account_id").eq("user_id",userId).eq("message_hash",messageHash).maybeSingle();if(existing){const reviewHash=await sha(messageHash+"|duplicate-review|"+requestId);const {data:review,error:reviewError}=await db.from("sms_capture_inbox").insert({user_id:userId,message_hash:reviewHash,sms_sender:sender||null,raw_message:raw,parsed_amount:parsed.amount,parsed_direction:parsed.direction,parsed_date:parsed.date,parsed_description:parsed.description,status:"duplicate",account_id:existing.account_id||null,account_identifier:parsed.account_identifier,reference_number:parsed.reference_number,ai_extraction_json:aiMetadata,ai_confidence:ai?.confidence??null,ai_extraction_status:aiExtractionStatus,ai_model:Deno.env.get("GEMINI_SMS_MODEL")||"gemini-3.5-flash-lite",parse_reason:"Repeated SMS. Original inbox record "+existing.id+" has status "+existing.status+". Review this duplicate; accepting will not create another Cash Book entry."}).select("id").single();if(reviewError){await logEvent({user_id:userId,event_type:"capture",outcome:"duplicate",sender,account_identifier:parsed.account_identifier,reference_number:parsed.reference_number,amount:parsed.amount,direction:parsed.direction,http_status:200,source_record_id:existing.id,detail:"Exact duplicate detected but duplicate review row could not be created: "+reviewError.message});return json({ok:true,duplicate:true,status:"duplicate",review_error:reviewError.message,original_inbox_id:existing.id})}await logEvent({user_id:userId,event_type:"capture",outcome:"duplicate",sender,account_identifier:parsed.account_identifier,reference_number:parsed.reference_number,amount:parsed.amount,direction:parsed.direction,http_status:200,source_record_id:review.id,detail:"Exact duplicate added to SMS review inbox; original inbox status: "+existing.status});return json({ok:true,duplicate:true,status:"duplicate",inbox_id:review.id,original_inbox_id:existing.id})}
 const merchantIdentity=ai?.merchant||String(parsed.description||"").split(/\s+(?:-|–|—|:)\s+/,1)[0];
 const merchantName=isMerchantCandidate(merchantIdentity)?String(merchantIdentity).replace(/\s+/g," ").trim().slice(0,100):"";
 const merchantKey=normalizeMerchantKey(merchantName);
 let savedParticulars=[];
 if(merchantKey){
  const {data:memory,error:memoryError}=await db.from("cashbook_merchant_particulars").select("particulars").eq("user_id",userId).eq("merchant_key",merchantKey).order("usage_count",{ascending:false}).order("last_used_at",{ascending:false}).limit(8);
  if(!memoryError)savedParticulars=(memory||[]).map((row:any)=>row.particulars);
  else await logEvent({user_id:userId,event_type:"capture",outcome:"particulars_suggestions_unavailable",sender,detail:memoryError.message});
 }
 const suggestedParticulars=buildParticularSuggestions(savedParticulars);

 let accountId=null,matchedBy=null,accountMappingAmbiguous=false;if(parsed.account_identifier){const {data:rules,error:rulesError}=await db.from("sms_capture_account_rules").select("account_id,account_identifier").eq("user_id",userId).not("account_identifier","is",null);if(rulesError){await logEvent({user_id:userId,event_type:"capture",outcome:"account_mapping_lookup_failed",sender,account_identifier:parsed.account_identifier,http_status:500,detail:rulesError.message});return json({error:"Account mapping lookup failed"},500)}const matches=(rules||[]).filter((r:any)=>accountIdentifiersMatch(parsed.account_identifier,r.account_identifier));const uniqueAccounts=[...new Set(matches.map((r:any)=>r.account_id))];if(uniqueAccounts.length===1){accountId=uniqueAccounts[0];matchedBy="account_identifier_digits"}else if(uniqueAccounts.length>1){accountMappingAmbiguous=true}}
 if(!accountId&&!accountMappingAmbiguous&&sender){const {data:rule}=await db.from("sms_capture_account_rules").select("account_id").eq("user_id",userId).eq("sender",sender).maybeSingle();if(rule?.account_id){accountId=rule.account_id;matchedBy="sender"}}
 if(!accountId&&!accountMappingAmbiguous){const {data:rule}=await db.from("sms_capture_account_rules").select("account_id").eq("user_id",userId).eq("sender","__default__").maybeSingle();accountId=rule?.account_id||null;if(accountId)matchedBy="default"} if(accountId){const {data:activeAccount,error:activeAccountError}=await db.from("bank_accounts").select("id").eq("id",accountId).eq("user_id",userId).eq("is_active",true).maybeSingle();if(activeAccountError){await logEvent({user_id:userId,event_type:"capture",outcome:"account_status_lookup_failed",sender,account_id:accountId,http_status:500,detail:activeAccountError.message});return json({error:"Account status lookup failed"},500)}if(!activeAccount){accountId=null;accountMappingAmbiguous=true;matchedBy="archived_account"}}
 let referenceDuplicate=null;
 let possibleDuplicate:any=null;
 if(parsed.reference_number){
  const {data:dup}=await db.from("sms_capture_inbox").select("id,status,movement_id,account_id").eq("user_id",userId).eq("reference_number",parsed.reference_number).in("status",["needs_review","posted"]).maybeSingle();
  referenceDuplicate=dup||null;
 } else if(parsed.amount!==null&&parsed.date&&parsed.direction&&parsed.description){
  const norm=(v:string)=>v.toLowerCase().replace(/[^a-z0-9]+/g," ").trim().replace(/\s+/g," ");
  const {data:priorInbox}=await db.from("sms_capture_inbox").select("id,parsed_description,account_id").eq("user_id",userId).eq("parsed_amount",parsed.amount).eq("parsed_date",parsed.date).eq("parsed_direction",parsed.direction).in("status",["needs_review","posted","duplicate"]).limit(20);
  const inboxMatch=(priorInbox||[]).find((r:any)=>norm(r.parsed_description||"")===norm(parsed.description));
  const {data:priorMoves}=await db.from("cash_movements").select("id,account_id,description").eq("user_id",userId).eq("amount",parsed.amount).eq("movement_date",parsed.date).eq("direction",parsed.direction).limit(20);
  const moveMatch=(priorMoves||[]).find((r:any)=>norm(r.description||"")===norm(parsed.description));
  if(inboxMatch||moveMatch) possibleDuplicate={id:inboxMatch?.id||moveMatch?.id,source:inboxMatch?"SMS inbox":"Cash Book"};
 }
 const {data:inbox,error:inErr}=await db.from("sms_capture_inbox").insert({user_id:userId,message_hash:messageHash,sms_sender:sender||null,raw_message:raw,parsed_amount:parsed.amount,parsed_direction:parsed.direction,parsed_date:parsed.date,parsed_description:parsed.description,status:referenceDuplicate?"duplicate":"needs_review",account_id:accountId,account_identifier:parsed.account_identifier,reference_number:parsed.reference_number,ai_extraction_json:aiMetadata,ai_confidence:ai?.confidence??null,ai_extraction_status:aiExtractionStatus,ai_model:Deno.env.get("GEMINI_SMS_MODEL")||"gemini-3.5-flash-lite",parse_reason:referenceDuplicate?"Reference number already captured: "+parsed.reference_number:possibleDuplicate?"Possible duplicate: same amount, date and description as "+possibleDuplicate.source+" record "+possibleDuplicate.id+". Manual review required.":(parsed.reason||(accountMappingAmbiguous?"Multiple accounts match the visible account digits; manual review required":!accountId?"No account mapping configured":null))}).select("id,internal_reference").single();if(inErr){if(inErr.code==="23505"){const {data:byHash}=await db.from("sms_capture_inbox").select("id,status").eq("user_id",userId).eq("message_hash",messageHash).maybeSingle();const {data:byRef}=!byHash&&parsed.reference_number?await db.from("sms_capture_inbox").select("id,status").eq("user_id",userId).eq("reference_number",parsed.reference_number).in("status",["needs_review","posted"]).maybeSingle():{data:null};const duplicateRecord=byHash||byRef;await logEvent({user_id:userId,event_type:"capture",outcome:"duplicate",sender,account_identifier:parsed.account_identifier,reference_number:parsed.reference_number,amount:parsed.amount,direction:parsed.direction,http_status:200,source_record_id:duplicateRecord?.id||null,detail:"Database uniqueness constraint blocked duplicate"});if(byHash)return json({ok:true,duplicate:true,status:byHash.status,inbox_id:byHash.id});return json({ok:true,duplicate:true,status:"duplicate",duplicate_of:byRef?.id||null,reference_number:parsed.reference_number})}await logEvent({user_id:userId,event_type:"capture",outcome:"inbox_write_failed",sender,account_identifier:parsed.account_identifier,reference_number:parsed.reference_number,amount:parsed.amount,direction:parsed.direction,http_status:500,detail:inErr.message});return json({error:inErr.message},500)}
 if(referenceDuplicate){await logEvent({user_id:userId,event_type:"capture",outcome:"duplicate",sender,account_identifier:parsed.account_identifier,reference_number:parsed.reference_number,amount:parsed.amount,direction:parsed.direction,http_status:200,source_record_id:inbox.id,detail:"Reference number already exists; duplicate inbox row retained"});return json({ok:true,status:"duplicate",inbox_id:inbox.id,duplicate_of:referenceDuplicate.id,reference_number:parsed.reference_number});}
 const canPost=canPostSmsTransaction(parsed,{accountId,possibleDuplicate:Boolean(possibleDuplicate),aiResult:ai});
 if(canPost){const {data:movement,error:moveErr}=await db.from("cash_movements").insert({user_id:userId,account_id:accountId,movement_date:parsed.date,direction:parsed.direction,amount:parsed.amount,movement_type:"sms_auto",sms_reference_number:parsed.reference_number||null,description:(parsed.description||"SMS transaction").slice(0,250),reference_note:"SMS capture "+(parsed.reference_number?"Ref "+parsed.reference_number:"")+" | Account "+(parsed.account_identifier||"unknown")}).select("id").single();if(!moveErr&&movement){await db.from("sms_capture_inbox").update({status:"posted",movement_id:movement.id,parse_reason:null}).eq("id",inbox.id);await logEvent({user_id:userId,event_type:"capture",outcome:"posted",sender,account_identifier:parsed.account_identifier,reference_number:parsed.reference_number,amount:parsed.amount,direction:parsed.direction,http_status:200,source_record_id:inbox.id,detail:"Cash Book movement created; mapping: "+(matchedBy||"unknown")});return json({ok:true,status:"posted",inbox_id:inbox.id,internal_reference:inbox.internal_reference,movement_id:movement.id,matched_by:matchedBy,merchant:merchantName||null,suggested_particulars:suggestedParticulars,parsed,ai_extraction_status:aiExtractionStatus,ai_confidence:ai?.confidence??null})}
  if(moveErr?.code==="23505"&&parsed.reference_number){await db.from("sms_capture_inbox").update({status:"duplicate",parse_reason:"SMS reference already exists in Cash Book; duplicate movement blocked."}).eq("id",inbox.id);await logEvent({user_id:userId,event_type:"capture",outcome:"duplicate",sender,account_identifier:parsed.account_identifier,reference_number:parsed.reference_number,amount:parsed.amount,direction:parsed.direction,http_status:200,source_record_id:inbox.id,detail:"Cash Book unique reference constraint blocked movement"});return json({ok:true,status:"duplicate",inbox_id:inbox.id,reference_number:parsed.reference_number})}
  await db.from("sms_capture_inbox").update({status:"needs_review",parse_reason:"Cash Book insert failed; manual review required. "+(moveErr?.message||"Unknown insert error")}).eq("id",inbox.id);await logEvent({user_id:userId,event_type:"capture",outcome:"cashbook_write_failed",sender,account_identifier:parsed.account_identifier,reference_number:parsed.reference_number,amount:parsed.amount,direction:parsed.direction,http_status:200,source_record_id:inbox.id,detail:moveErr?.message||"Cash Book insert failed; record retained for manual review"});return json({ok:true,status:"needs_review",inbox_id:inbox.id,internal_reference:inbox.internal_reference,merchant:merchantName||null,suggested_particulars:suggestedParticulars,reason:"Cash Book insert failed; manual review required"})}
 await logEvent({user_id:userId,event_type:"capture",outcome:"needs_review",sender,account_identifier:parsed.account_identifier,reference_number:parsed.reference_number,amount:parsed.amount,direction:parsed.direction,http_status:200,source_record_id:inbox.id,detail:parsed.reason||(accountMappingAmbiguous?"Multiple accounts match the visible account digits; manual review required":!accountId?"No account mapping configured":"Needs manual confirmation")});
 return json({ok:true,status:"needs_review",inbox_id:inbox.id,internal_reference:inbox.internal_reference,matched_by:matchedBy,merchant:merchantName||null,suggested_particulars:suggestedParticulars,parsed,ai_extraction_status:aiExtractionStatus,ai_confidence:ai?.confidence??null,reason:parsed.reason||(!accountId?"No account mapping configured":"Needs manual confirmation")});
});
