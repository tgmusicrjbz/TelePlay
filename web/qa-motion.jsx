import React from "react"
import {createRoot} from "react-dom/client"
import {QueryClient,QueryClientProvider} from "@tanstack/react-query"
import MediaPlayer from "./src/components/MediaPlayer"
import {useAppStore} from "./src/lib/store"
import {renderAppearance,useAppearance,updateAppearance} from "./src/lib/appearance"
import "./src/index.css"
import "./src/player-layout.css"
import "./src/notionyar/notionyar.css"
const params=new URLSearchParams(location.search);
updateAppearance({videoActionColor:"#ffbd59",mode:params.get("light")?"light":"dark",palette:"pulse"});
renderAppearance(useAppearance.getState().prefs,"files",true)
const src=URL.createObjectURL(await (await fetch('/qa-motion.mp4')).blob())
const files=["گردش در اصفهان","پل خواجو در شب","باغ پرندگان","بازار نقش جهان","بازگشت از سفر","یادداشت‌های سفر"].map((name,i)=>({id:i+1,file_name:name+".mp4",file_type:params.get("audio")?"audio":"video",stream_url:src,width:480,height:270,duration:60,description:"غروب کنار زاینده‌رود\nاز پل خواجو تا سی‌وسه‌پل با دوچرخه",tags:[]}))
useAppStore.getState().startQueue(files,0)
createRoot(document.getElementById("root")).render(<QueryClientProvider client={new QueryClient()}><MediaPlayer/></QueryClientProvider>)
