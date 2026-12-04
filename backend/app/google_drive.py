"""Google OAuth and Drive API helpers. Tokens are encrypted at rest."""
from __future__ import annotations

import asyncio, json, mimetypes, re, time
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlsplit, urlunsplit
from urllib.request import Request, urlopen
from jose import jwt
from .config import get_settings
from .encrypted_data import decrypt_value, encrypt_value

settings=get_settings()
FULL_SCOPE="openid email https://www.googleapis.com/auth/drive"
PICKER_SCOPE="openid email https://www.googleapis.com/auth/drive.file"

def full_configured()->bool: return bool(settings.google_client_id and settings.google_client_secret)
def picker_configured()->bool:
    return bool(settings.google_picker_client_id and settings.google_picker_client_secret and settings.google_picker_api_key and settings.google_picker_app_id)
def configured()->bool: return full_configured() or picker_configured()

def _clean_public_url(value:str)->str:
    """Normalize dashboard/env values and reject accidental Markdown URLs."""
    raw=(value or "").strip().strip('"\'')
    markdown=re.fullmatch(r"\[[^]]+\]\((https?://[^)]+)\)",raw)
    if markdown: raw=markdown.group(1)
    if raw and "://" not in raw: raw=f"https://{raw}"
    parsed=urlsplit(raw)
    if parsed.scheme not in {"http","https"} or not parsed.netloc:
        raise ValueError("آدرس عمومی برنامه معتبر نیست؛ WEB_BASE_URL را با https:// وارد کن.")
    return urlunsplit((parsed.scheme,parsed.netloc,parsed.path.rstrip('/'),"",""))

def web_base_url()->str:
    return _clean_public_url(settings.web_base_url)

def redirect_uri(mode:str="full")->str:
    base=web_base_url()
    # The callback is served by the same FastAPI origin as the web app. Derive
    # it from WEB_BASE_URL so an old GOOGLE_REDIRECT_URI cannot send users to a
    # retired domain. Local development can still provide an explicit callback.
    if urlsplit(base).hostname not in {"localhost","127.0.0.1"}:
        return f"{base}/api/files/drive/oauth/callback"
    configured_uri=settings.google_picker_redirect_uri if mode=="picker" else settings.google_redirect_uri
    return _clean_public_url(configured_uri) if configured_uri else f"{base}/api/files/drive/oauth/callback"

def _oauth_config(mode:str)->tuple[str,str,str,str]:
    if mode=="picker":
        if not picker_configured(): raise ValueError("انتخاب‌گر عمومی گوگل هنوز روی سرور تنظیم نشده است.")
        return settings.google_picker_client_id,settings.google_picker_client_secret,redirect_uri("picker"),PICKER_SCOPE
    if not full_configured(): raise ValueError("اتصال کامل گوگل هنوز روی سرور تنظیم نشده است.")
    return settings.google_client_id,settings.google_client_secret,redirect_uri("full"),FULL_SCOPE
def encrypt_credentials(value:dict)->str: return encrypt_value(json.dumps(value),context="google-drive:v1")
def decrypt_credentials(value:str|None)->dict:
    try:
        decrypted=decrypt_value(value,context="google-drive:v1")
        return json.loads(decrypted) if decrypted else {}
    except (ValueError,TypeError,json.JSONDecodeError): return {}

def account_key(account:dict)->str:
    return f"{account.get('email','')}|{account.get('mode','full')}"

def credential_accounts(value:str|None,fallback_email:str|None=None)->tuple[list[dict],str|None]:
    stored=decrypt_credentials(value)
    if isinstance(stored.get("accounts"),list):
        accounts=[{**item,"mode":item.get("mode","full")} for item in stored["accounts"] if isinstance(item,dict) and item.get("email")]
        active=stored.get("active_key")
        if not active and stored.get("active_email"):
            match=next((item for item in accounts if item.get("email")==stored["active_email"]),None)
            active=account_key(match) if match else None
        return accounts,active or (account_key(accounts[0]) if accounts else None)
    if stored.get("access_token") or stored.get("refresh_token"):
        email=stored.get("email") or fallback_email
        account={**stored,"email":email,"mode":stored.get("mode","full")}
        return ([account] if email else []),account_key(account) if email else None
    return [],None

def encrypt_account_store(accounts:list[dict],active_key:str|None)->str|None:
    active=next((item for item in accounts if account_key(item)==active_key),None)
    return encrypt_credentials({"accounts":accounts,"active_key":active_key,"active_email":active.get("email") if active else None}) if accounts else None

def authorization_url(user_id:int,mode:str="full")->str:
    client_id,_,callback,scope=_oauth_config(mode)
    state=jwt.encode({"sub":str(user_id),"purpose":"google-drive","mode":mode,"exp":int(time.time())+600},settings.jwt_secret,algorithm="HS256")
    return "https://accounts.google.com/o/oauth2/v2/auth?"+urlencode({"client_id":client_id,"redirect_uri":callback,"response_type":"code","scope":scope,"access_type":"offline","prompt":"consent select_account","include_granted_scopes":"true","state":state})

def decode_state(state:str)->tuple[int,str]:
    data=jwt.decode(state,settings.jwt_secret,algorithms=["HS256"])
    if data.get("purpose")!="google-drive": raise ValueError("invalid state")
    mode=data.get("mode","full")
    if mode not in {"full","picker"}: raise ValueError("invalid mode")
    return int(data["sub"]),mode

def _json_request(url:str,*,data:dict|None=None,token:str|None=None)->dict:
    body=urlencode(data).encode() if data is not None else None
    headers={"Accept":"application/json"}
    if body is not None: headers["Content-Type"]="application/x-www-form-urlencoded"
    if token: headers["Authorization"]=f"Bearer {token}"
    with urlopen(Request(url,data=body,headers=headers),timeout=30) as response: return json.loads(response.read())

async def exchange_code(code:str,mode:str="full")->dict:
    client_id,client_secret,callback,_=_oauth_config(mode)
    return await asyncio.to_thread(_json_request,"https://oauth2.googleapis.com/token",data={"code":code,"client_id":client_id,"client_secret":client_secret,"redirect_uri":callback,"grant_type":"authorization_code"})

def active_credentials(user)->tuple[list[dict],dict|None]:
    accounts,active_key=credential_accounts(user.google_drive_credentials_encrypted,user.google_drive_email)
    return accounts,next((item for item in accounts if account_key(item)==active_key),accounts[0] if accounts else None)

async def access_token(user,db)->str:
    accounts,credentials=active_credentials(user)
    if not credentials: raise ValueError("حساب گوگل متصل نیست.")
    if credentials.get("access_token") and float(credentials.get("expires_at",0))>time.time()+60: return credentials["access_token"]
    refresh=credentials.get("refresh_token")
    if not refresh: raise ValueError("اتصال گوگل منقضی شده؛ دوباره متصلش کن.")
    mode=credentials.get("mode","full")
    client_id,client_secret,_,_=_oauth_config(mode)
    fresh=await asyncio.to_thread(_json_request,"https://oauth2.googleapis.com/token",data={"refresh_token":refresh,"client_id":client_id,"client_secret":client_secret,"grant_type":"refresh_token"})
    credentials.update(fresh); credentials["refresh_token"]=refresh; credentials["expires_at"]=time.time()+int(fresh.get("expires_in",3600))
    key=account_key(credentials)
    accounts=[credentials if account_key(item)==key else item for item in accounts]
    user.google_drive_credentials_encrypted=encrypt_account_store(accounts,key); await db.commit()
    return credentials["access_token"]

async def picker_bootstrap(user,db)->dict:
    _,credentials=active_credentials(user)
    if not credentials: raise ValueError("اول حساب گوگل را متصل کن.")
    if credentials.get("mode","full")!="picker": raise ValueError("برای انتخاب‌گر، اتصال محدود گوگل را فعال کن.")
    token=await access_token(user,db)
    return {"access_token":token,"developer_key":settings.google_picker_api_key,"app_id":settings.google_picker_app_id}

async def account_email(token:str)->str|None:
    try: return (await asyncio.to_thread(_json_request,"https://openidconnect.googleapis.com/v1/userinfo",token=token)).get("email")
    except Exception: return None

async def list_files(token:str,folder_id:str="root",query:str="")->list[dict]:
    conditions=["trashed = false"]
    if query.strip(): conditions.append(f"name contains '{query.strip().replace(chr(39), chr(92)+chr(39))}'")
    else: conditions.append(f"'{folder_id}' in parents")
    params={"q":" and ".join(conditions),"pageSize":"100","orderBy":"folder,name","fields":"files(id,name,mimeType,size,modifiedTime,thumbnailLink,iconLink)"}
    result=await asyncio.to_thread(_json_request,"https://www.googleapis.com/drive/v3/files?"+urlencode(params),token=token)
    return result.get("files",[])

def _upload_resumable(token:str,path:str,name:str,folder_id:str="root",mime_type:str|None=None,progress=None,cancelled=None)->dict:
    """Upload a local file without buffering it in memory."""
    source=Path(path)
    size=source.stat().st_size
    content_type=mime_type or mimetypes.guess_type(name)[0] or "application/octet-stream"
    metadata={"name":name}
    if folder_id and folder_id!="root": metadata["parents"]=[folder_id]
    request=Request(
        "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,name,size,webViewLink",
        data=json.dumps(metadata,ensure_ascii=False).encode("utf-8"),method="POST",
        headers={"Authorization":f"Bearer {token}","Content-Type":"application/json; charset=UTF-8","X-Upload-Content-Type":content_type,"X-Upload-Content-Length":str(size)},
    )
    try:
        with urlopen(request,timeout=45) as response: session_url=response.headers.get("Location")
    except HTTPError as error:
        if error.code in {401,403}:
            raise PermissionError("اتصال گوگل اجازهٔ آپلود ندارد؛ حساب گوگل را یک‌بار دوباره متصل کن.") from error
        raise
    if not session_url: raise RuntimeError("گوگل درایو نشانی ادامهٔ آپلود را برنگرداند.")
    if size==0:
        with urlopen(Request(session_url,data=b"",method="PUT",headers={"Content-Type":content_type,"Content-Length":"0","Content-Range":"bytes */0"}),timeout=45) as response:
            return json.loads(response.read() or b"{}")
    chunk_size=8*1024*1024
    sent=0
    stalled=0
    result={}
    def confirmed_offset(headers)->int:
        match=re.fullmatch(r"bytes=0-(\d+)",str(headers.get("Range", "")))
        return min(size,int(match.group(1))+1) if match else 0
    def check_status()->tuple[int,dict]:
        status=Request(session_url,data=b"",method="PUT",headers={"Content-Length":"0","Content-Range":f"bytes */{size}"})
        try:
            with urlopen(status,timeout=45) as response:
                return size,json.loads(response.read() or b"{}")
        except HTTPError as error:
            if error.code==308:return confirmed_offset(error.headers),{}
            raise
    with source.open("rb") as stream:
        while sent<size:
            previous_sent=sent
            if cancelled and cancelled(): raise InterruptedError("cancelled")
            stream.seek(sent)
            chunk=stream.read(min(chunk_size,size-sent))
            if not chunk:raise RuntimeError("خواندن فایل برای آپلود کامل نشد.")
            end=sent+len(chunk)-1
            part=Request(session_url,data=chunk,method="PUT",headers={"Content-Type":content_type,"Content-Length":str(len(chunk)),"Content-Range":f"bytes {sent}-{end}/{size}"})
            for attempt in range(4):
                try:
                    with urlopen(part,timeout=120) as response:
                        result=json.loads(response.read() or b"{}")
                        sent=size
                    break
                except HTTPError as error:
                    if error.code==308:
                        sent=confirmed_offset(error.headers)
                        break
                    if error.code not in {429,500,502,503,504} or attempt==3:raise
                except (URLError,TimeoutError):
                    if attempt==3:raise
                time.sleep(min(2**attempt,8))
                sent,result=check_status()
                if result or sent!=end-len(chunk)+1:break
            if progress: progress(sent,size)
            stalled=stalled+1 if sent<=previous_sent and not result else 0
            if stalled>=4:
                raise RuntimeError("گوگل درایو پیشرفت آپلود را تأیید نکرد؛ ارسال متوقف شد تا فایل ناقص ثبت نشود.")
    if not result:
        sent,result=check_status()
    if sent!=size or not result.get("id") or int(result.get("size",-1))!=size:
        raise RuntimeError("حجم فایل ذخیره‌شده در گوگل درایو با فایل اصلی برابر نیست؛ آپلود کامل نشد.")
    return result

async def upload_file(token:str,path:str,name:str,folder_id:str="root",mime_type:str|None=None,progress=None,cancelled=None)->dict:
    return await asyncio.to_thread(_upload_resumable,token,path,name,folder_id,mime_type,progress,cancelled)
