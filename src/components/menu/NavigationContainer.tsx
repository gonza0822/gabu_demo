'use client';

import { ReactElement, useEffect } from "react";
import NavigationMenu from "./NavigationMenu";
import Header from "./Header";
import { useRouter } from "next/navigation";
import { useDispatch } from "react-redux";
import { authorizationActions } from "@/store/authorizationSlice";
import { syncWorkspacePath } from "@/util/navigation/syncWorkspacePath";

export default function NavigationContainer({children} : {children : React.ReactNode}) : ReactElement {
    const router = useRouter();
    const dispatch = useDispatch();

    async function validateSession() {
        const res = await fetch('/api/session?isInSession=true');
    
        const data = await res.json();

        if(!res.ok || (data.status && data.status === 500) || !data.sessionExists){
            router.push('/');
            return;
        }
        if (typeof data.user === "string" && data.user.trim()) {
            dispatch(authorizationActions.setUser({ user: data.user.trim() }));
        }
    }


    useEffect(() => {
        // El loader de login permanece hasta acá para evitar flash del formulario.
        dispatch(authorizationActions.LogginIn({ isLogging: false }));
        try {
            const savedClient = window.localStorage.getItem("gabu-client");
            if (savedClient) {
                dispatch(authorizationActions.clientConnect({ client: savedClient }));
            }
        } catch {
            /* noop */
        }
        validateSession();
    }, [dispatch]);

    return (      
        <div className="flex h-dvh items-start overflow-hidden md:h-screen" id="app">
            <>
                <aside className="hidden h-full w-[20%] min-h-0 flex-col bg-gabu-900 md:flex">
                    <div className="w-full flex justify-center py-3 flex-none">
                        <img src="/assets/gabu_logo.png" alt="gabu_logo" className="brightness-200 h-[80px] w-[80px] btn-home cursor-pointer" onClick={() => syncWorkspacePath('/home', router)}/>
                    </div>
                    <NavigationMenu/>
                </aside>
                <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
                    <div className="hidden md:block">
                        <Header/>
                    </div>
                    <div className="min-h-0 flex-1 overflow-hidden">
                        {children}
                    </div>
                </div>
            </>
        </div>
    );
}