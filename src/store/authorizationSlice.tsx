import { createSlice, PayloadAction } from "@reduxjs/toolkit";

type AuthorizationState = {
    logged: boolean,
    connected: boolean,
    isLogging: boolean,
    user: string | null,
    client: string,
    supervisor: boolean,
}

const initialAuthorizationState : AuthorizationState = {
    logged: false,
    connected: false,
    user: null,
    client: '',
    isLogging: false,
    supervisor: false,
}

const authorizationSlice = createSlice({
    name: 'authSlice',
    initialState: initialAuthorizationState,
    reducers: {
        login(state: AuthorizationState, action: PayloadAction<{user: string, supervisor: boolean}>){
            state.logged = true;
            state.user = action.payload.user;
            state.supervisor = action.payload.supervisor;
            // isLogging se apaga al montar NavigationContainer (evita flash del form).
        },
        LogginIn(state: AuthorizationState, action: PayloadAction<{isLogging: boolean}>){
            state.isLogging = action.payload.isLogging;
        },
        clientConnect(state: AuthorizationState, action: PayloadAction<{client: string}>){
            state.client = action.payload.client;
            state.connected = true;
        },
        logout(state: AuthorizationState) {
            state.logged = false;
            state.connected = false;
            state.user = null;
            state.client = '';
            state.isLogging = false;
            state.supervisor = false;
        },
        setLogin(state: AuthorizationState, action: PayloadAction<{auth: AuthorizationState}>){
            return action.payload.auth;
        },
        setUser(state: AuthorizationState, action: PayloadAction<{user: string}>){
            state.user = action.payload.user;
            state.logged = true;
        }
    }
});

export const authorizationActions = authorizationSlice.actions;

export default authorizationSlice.reducer;

