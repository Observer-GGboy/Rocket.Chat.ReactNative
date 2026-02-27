import { type Action } from 'redux';
import { delay, put, takeEvery, fork, take, call as takeSagaCall, spawn } from 'redux-saga/effects';
import { call } from 'typed-redux-saga';
import { AccessibilityInfo, NativeModules, Platform, NativeEventEmitter, DeviceEventEmitter } from 'react-native';

import { VIDEO_CONF } from '../actions/actionsTypes';
import { removeVideoConfCall, setCalling, setVideoConfCall, type TCallProps } from '../actions/videoConf';
import { hideActionSheetRef } from '../containers/ActionSheet';
import { INAPP_NOTIFICATION_EMITTER } from '../containers/InAppNotification';
import IncomingCallNotification from '../containers/InAppNotification/IncomingCallNotification';
import i18n from '../i18n';
import { getSubscriptionByRoomId } from '../lib/database/services/Subscription';
import { appSelector } from '../lib/hooks/useAppSelector';
import { callJitsi } from '../lib/methods/callJitsi';
import { compareServerVersion, showErrorAlert } from '../lib/methods/helpers';
import EventEmitter from '../lib/methods/helpers/events';
import log from '../lib/methods/helpers/log';
import { hideNotification } from '../lib/methods/helpers/notifications';
import { showToast } from '../lib/methods/helpers/showToast';
import { videoConfJoin } from '../lib/methods/videoConf';
import { videoConferenceCancel, notifyUser, videoConferenceStart } from '../lib/services/restApi';
import { type ICallInfo } from '../reducers/videoConf';

// CallKit 和 LiveKit Native Modules (仅 iOS)
// @ts-ignore - NativeModules 可能没有类型定义
const { RCCallKitManager, RCLiveKitManager } = Platform.OS === 'ios' ? NativeModules : { RCCallKitManager: null, RCLiveKitManager: null };

// 创建事件发射器
const callKitEmitter = Platform.OS === 'ios' && RCCallKitManager
	? new NativeEventEmitter(RCCallKitManager)
	: null;
const liveKitEmitter = Platform.OS === 'ios' && RCLiveKitManager
	? new NativeEventEmitter(RCLiveKitManager)
	: null;

interface IGenericAction extends Action {
	type: string;
}

type THandleGeneric = IGenericAction & {
	data: any;
};

type TInitCallGeneric = IGenericAction & {
	payload: TCallProps;
};

type TCancelCallGeneric = IGenericAction & {
	payload?: { callId?: string };
};

type TAcceptCallGeneric = IGenericAction & {
	payload: { callId: string };
};

// The interval between attempts to call the remote user
const CALL_INTERVAL = 3000;
// How many attempts to call we're gonna make
const CALL_ATTEMPT_LIMIT = 10;

async function* onDirectCall(payload: ICallInfo) {
	const calls = yield* appSelector(state => state.videoConf.calls);
	const currentCall = calls.find(c => c.callId === payload.callId);
	const hasAnotherCall = calls.find(c => c.action === 'call');
	if (hasAnotherCall && hasAnotherCall.callId !== payload.callId) return;
	const foreground = yield* appSelector(state => state.app.foreground);

	// 如果是 iOS 平台且有 CallKit，使用 CallKit 报告来电
	if (Platform.OS === 'ios' && RCCallKitManager) {
		try {
			// 获取来电者用户信息
			const user = yield* appSelector(state => state.login.user);
			const subscriptions = yield* appSelector(state => state.subscriptions);
			const subscription = subscriptions.find((sub: any) => sub.rid === payload.rid);
			const callerName = subscription?.name || subscription?.fname || user.username || 'Unknown';

			// 调用 CallKit 报告来电
			await RCCallKitManager.reportIncomingCall(
				payload.callId,
				callerName,
				payload.uid
			);

			log('[CallKit] Incoming call reported:', payload.callId, callerName);
		} catch (error) {
			log('[CallKit] Failed to report incoming call:', error);
			// CallKit 失败时，回退到自定义来电 UI
			showIncomingCallNotification(payload);
		}
	} else if (!currentCall && foreground) {
		// 非 iOS 或 CallKit 不可用时，使用自定义来电 UI
		showIncomingCallNotification(payload);
	}
}

/**
 * 显示自定义来电通知 UI（CallKit 不可用时的回退方案）
 */
function showIncomingCallNotification(payload: ICallInfo) {
	EventEmitter.emit(INAPP_NOTIFICATION_EMITTER, {
		// @ts-ignore - Component props do not match Event emitter props
		customComponent: IncomingCallNotification,
		customTime: 30000,
		customNotification: true,
		hideOnPress: false,
		swipeEnabled: false,
		...payload
	});
}

function* onDirectCallCanceled(payload: ICallInfo) {
	const calls = yield* appSelector(state => state.videoConf.calls);
	const currentCall = calls.find(c => c.callId === payload.callId);
	if (currentCall) {
		yield put(removeVideoConfCall(currentCall));
		hideNotification();
		// Delay to hide the notification and move the accessibility focus
		setTimeout(() => {
			AccessibilityInfo.announceForAccessibility(i18n.t('Call_was_canceled_before_being_answered'));
		}, 1200);
	}
}

function* onDirectCallAccepted({ callId, rid, uid, action }: ICallInfo) {
	try {
		const calls = yield* appSelector(state => state.videoConf.calls);
		const userId = yield* appSelector(state => state.login.user.id);
		const currentCall = calls.find(c => c.callId === callId);
		if (currentCall && currentCall.action === 'calling') {
			yield call(notifyUser, `${uid}/video-conference`, { action: 'confirmed', params: { uid: userId, rid, callId } });
			yield put(setVideoConfCall({ callId, rid, uid, action }));
		}
	} catch {
		// do nothing
	}
}

function* onDirectCallRejected() {
	yield call(cancelCall, {});
	showToast(i18n.t('Call_rejected'));
	yield call(hideActionSheetRef);
}

function* onDirectCallConfirmed(payload: ICallInfo) {
	const calls = yield* appSelector(state => state.videoConf.calls);
	const currentCall = calls.find(c => c.callId === payload.callId);
	if (currentCall) {
		yield put(removeVideoConfCall(currentCall));
		yield call(hideActionSheetRef);
		if (currentCall.action === 'accepted') {
			videoConfJoin(payload.callId, false, true);
		} else {
			hideNotification();
		}
	}
}

function* onDirectCallJoined(payload: ICallInfo) {
	const calls = yield* appSelector(state => state.videoConf.calls);
	const currentCall = calls.find(c => c.callId === payload.callId);
	if (currentCall && (currentCall.action === 'accepted' || currentCall.action === 'calling')) {
		yield put(setCalling(false));
		yield put(removeVideoConfCall(currentCall));
		yield call(hideActionSheetRef);
		videoConfJoin(payload.callId, false, true);
	}
}

function* onDirectCallEnded(payload: ICallInfo) {
	const calls = yield* appSelector(state => state.videoConf.calls);
	const currentCall = calls.find(c => c.callId === payload.callId);
	if (currentCall) {
		yield put(removeVideoConfCall(currentCall));
		hideNotification();
	}
}

function* handleVideoConfIncomingWebsocketMessages({ data }: { data: any }) {
	const { action, params } = data.action;

	if (!action || typeof action !== 'string') {
		return;
	}
	if (!params || typeof params !== 'object' || !params.callId || !params.uid || !params.rid) {
		return;
	}
	const prop = { ...params, action };
	switch (action) {
		case 'call':
			yield call(onDirectCall, prop);
			break;
		case 'canceled':
			yield call(onDirectCallCanceled, prop);
			break;
		case 'accepted':
			yield call(onDirectCallAccepted, prop);
			break;
		case 'rejected':
			yield call(onDirectCallRejected, prop);
			break;
		case 'confirmed':
			yield call(onDirectCallConfirmed, prop);
			break;
		case 'join':
			yield call(onDirectCallJoined, prop);
			break;
		case 'end':
			yield call(onDirectCallEnded, prop);
			break;
	}
}

async function* initCall({ payload: { mic, cam, direct, rid } }: { payload: TCallProps }) {
	yield put(setCalling(true));
	const serverVersion = yield* appSelector(state => state.server.version);
	const isServer5OrNewer = compareServerVersion(serverVersion, 'greaterThanOrEqualTo', '5.0.0');
	if (isServer5OrNewer) {
		try {
			const videoConfResponse = yield* call(videoConferenceStart, rid);
			if (videoConfResponse.success) {
				if (direct && videoConfResponse.data.type === 'direct') {
					// iOS 平台使用 CallKit 报告去电
					if (Platform.OS === 'ios' && RCCallKitManager) {
						try {
							const subscriptions = yield* appSelector(state => state.subscriptions);
							const subscription = subscriptions.find((sub: any) => sub.rid === rid);
							const calleeName = subscription?.name || subscription?.fname || 'Unknown';

							await RCCallKitManager.reportOutgoingCall(
								videoConfResponse.data.callId,
								calleeName,
								videoConfResponse.data.calleeId
							);

							log('[CallKit] Outgoing call reported:', videoConfResponse.data.callId, calleeName);
						} catch (error) {
							log('[CallKit] Failed to report outgoing call:', error);
						}
					}

					yield call(callUser, { rid, uid: videoConfResponse.data.calleeId, callId: videoConfResponse.data.callId });
				} else {
					videoConfJoin(videoConfResponse.data.callId, cam, mic);
					yield call(hideActionSheetRef);
					yield put(setCalling(false));
				}
			}
		} catch (e) {
			yield put(setCalling(false));
			showErrorAlert(i18n.t('error-init-video-conf'));
			log(e);
		}
	} else {
		const sub = yield* call(getSubscriptionByRoomId, rid);
		if (sub) {
			callJitsi({ room: sub, cam });
			yield put(setCalling(false));
		}
	}
}

function* giveUp({ rid, uid, callId, rejected }: { rid: string; uid: string; callId: string; rejected?: boolean }) {
	yield put(removeVideoConfCall({ rid, uid, callId }));
	yield call(notifyUser, `${uid}/video-conference`, { action: rejected ? 'rejected' : 'canceled', params: { uid, rid, callId } });
	if (!rejected) {
		yield put(setCalling(false));
		yield call(videoConferenceCancel, callId);
	}
}

function* cancelCall({ payload }: { payload?: { callId?: string } }) {
	try {
		const calls = yield* appSelector(state => state.videoConf.calls);
		if (payload?.callId) {
			const currentCall = calls.find(c => c.callId === payload.callId);
			if (currentCall) {
				yield call(giveUp, { ...currentCall, rejected: true });
			}
		} else {
			const currentCall = calls.find(c => c.action === 'calling');
			if (currentCall && currentCall.callId) {
				yield call(giveUp, currentCall);
			}
		}
	} catch {
		// do nothing
	}
}

function* callUser({ rid, uid, callId }: { rid: string; uid: string; callId: string }) {
	try {
		const userId = yield* appSelector(state => state.login.user.id);
		yield put(setVideoConfCall({ rid, uid, callId, action: 'calling' }));
		for (let attempt = 1; attempt <= CALL_ATTEMPT_LIMIT; attempt++) {
			if (attempt < CALL_ATTEMPT_LIMIT) {
				const calls = yield* appSelector(state => state.videoConf.calls);
				const currentCall = calls.find(c => c.callId === callId);
				if (!currentCall || currentCall.action !== 'calling') {
					break;
				}
				yield call(notifyUser, `${uid}/video-conference`, { action: 'call', params: { uid: userId, rid, callId } });
				yield delay(CALL_INTERVAL);
			} else {
				hideActionSheetRef();
				yield call(giveUp, { uid, rid, callId });
				break;
			}
		}
	} catch {
		// do nothing
	}
}

function* acceptCall({ payload: { callId } }: { payload: { callId: string } }) {
	try {
		const calls = yield* appSelector(state => state.videoConf.calls);
		const currentCall = calls.find(c => c.callId === callId);
		if (currentCall && currentCall.action === 'call') {
			const userId = yield* appSelector(state => state.login.user.id);
			yield call(notifyUser, `${currentCall.uid}/video-conference`, {
				action: 'accepted',
				params: { uid: userId, rid: currentCall.rid, callId: currentCall.callId }
			});
			yield put(setVideoConfCall({ ...currentCall, action: 'accepted' }));
			hideNotification();
		}
	} catch {
		// do nothing
	}
}

/**
 * 监听 CallKit 事件（仅 iOS）
 * 处理用户在系统来电界面上的操作（接听、挂断、静音等）
 */
function* listenToCallKitEvents() {
	if (!callKitEmitter) {
		return; // 非 iOS 或 CallKit 不可用时跳过
	}

	// 使用 eventChannel 监听 CallKit 事件
	// @ts-ignore - eventChannel 未定义类型
	const channel = yield takeSagaCall(eventChannel, (emit: (action: { type: string; callId: string; data?: any }) => void) => {
		// 监听接听事件
		const answerSubscription = callKitEmitter?.addListener('CallAnswered', (data: { callId: string }) => {
			emit({ type: 'ANSWER', callId: data.callId });
		});

		// 监听挂断事件
		const endSubscription = callKitEmitter?.addListener('CallEnded', (data: { callId: string }) => {
			emit({ type: 'END', callId: data.callId });
		});

		// 监听开始通话事件
		const startSubscription = callKitEmitter?.addListener('CallStarted', (data: { callId: string }) => {
			emit({ type: 'START', callId: data.callId });
		});

		// 监听静音事件
		const muteSubscription = callKitEmitter?.addListener('CallMuted', (data: { callId: string; muted: boolean }) => {
			emit({ type: 'MUTE', callId: data.callId, data });
		});

		// 返回清理函数
		return () => {
			answerSubscription?.remove();
			endSubscription?.remove();
			startSubscription?.remove();
			muteSubscription?.remove();
		};
	});

	while (true) {
		const action = yield take(channel);

		switch (action.type) {
			case 'ANSWER':
				yield call(handleCallKitAnswer, action.callId);
				break;
			case 'END':
				yield call(handleCallKitEnd, action.callId);
				break;
			case 'START':
				yield call(handleCallKitStart, action.callId);
				break;
			case 'MUTE':
				yield call(handleCallKitMute, action.callId, action.data?.muted);
				break;
		}
	}
}

/**
 * 处理 CallKit 接听事件
 * 连接 LiveKit 并通知对方
 */
async function* handleCallKitAnswer(callId: string) {
	log('[CallKit] Call answered:', callId);

	try {
		// 获取当前通话信息
		const calls = yield* appSelector(state => state.videoConf.calls);
		const currentCall = calls.find((c: ICallInfo) => c.callId === callId);

		if (!currentCall) {
			log('[CallKit] Call not found:', callId);
			return;
		}

		// 通知对方已接听
		const userId = yield* appSelector(state => state.login.user.id);
		yield call(notifyUser, `${currentCall.uid}/video-conference`, {
			action: 'accepted',
			params: { uid: userId, rid: currentCall.rid, callId }
		});

		yield put(setVideoConfCall({ ...currentCall, action: 'accepted' }));

		// 连接 LiveKit（需要后端生成 Token）
		if (RCLiveKitManager) {
			try {
				// TODO: 从后端获取 LiveKit Token
				// 这里暂时使用占位符，实际需要调用后端 API
				const liveKitToken = 'placeholder_token';

				await RCLiveKitManager.connectToRoom(
					'wss://livekit.yzrjc.cn',
					liveKitToken,
					callId
				);

				log('[LiveKit] Connected to room:', callId);
			} catch (error) {
				log('[LiveKit] Failed to connect:', error);
				// LiveKit 连接失败时，回退到 Jitsi
				videoConfJoin(callId, false, true);
			}
		} else {
			// LiveKit 不可用时，使用 Jitsi
			videoConfJoin(callId, false, true);
		}
	} catch (error) {
		log('[CallKit] Error handling answer:', error);
	}
}

/**
 * 处理 CallKit 挂断事件
 */
async function* handleCallKitEnd(callId: string) {
	log('[CallKit] Call ended:', callId);

	try {
		// 断开 LiveKit
		if (RCLiveKitManager) {
			try {
				await RCLiveKitManager.disconnect();
				log('[LiveKit] Disconnected');
			} catch (error) {
				log('[LiveKit] Error disconnecting:', error);
			}
		}

		// 通知对方通话结束
		const calls = yield* appSelector(state => state.videoConf.calls);
		const currentCall = calls.find((c: ICallInfo) => c.callId === callId);

		if (currentCall) {
			const userId = yield* appSelector(state => state.login.user.id);
			yield call(notifyUser, `${currentCall.uid}/video-conference`, {
				action: 'end',
				params: { uid: userId, rid: currentCall.rid, callId }
			});

			yield put(removeVideoConfCall({ callId }));
		}

		yield put(setCalling(false));
		hideNotification();
	} catch (error) {
		log('[CallKit] Error handling end:', error);
	}
}

/**
 * 处理 CallKit 开始通话事件
 */
function* handleCallKitStart(callId: string) {
	log('[CallKit] Call started:', callId);
	// 通话开始时的处理（如果需要）
}

/**
 * 处理 CallKit 静音事件
 */
async function* handleCallKitMute(callId: string, muted?: boolean) {
	log('[CallKit] Call muted:', callId, muted);

	// 同步到 LiveKit
	if (RCLiveKitManager) {
		try {
			// 获取当前静音状态
			const status = await RCLiveKitManager.getConnectionStatus();

			// 如果状态不一致，则切换
			if (status.muted !== muted) {
				await RCLiveKitManager.toggleMute();
			}
		} catch (error) {
			log('[LiveKit] Error toggling mute:', error);
		}
	}
}

/**
 * 创建事件通道（用于 React Native 事件监听）
 */
function eventChannel(emit: (action: any) => void) {
	return () => {
		// 清理函数在监听器 remove 时调用
	};
}

export default function* root(): Generator {
	yield takeEvery<THandleGeneric>(VIDEO_CONF.HANDLE_INCOMING_WEBSOCKET_MESSAGES, handleVideoConfIncomingWebsocketMessages);
	yield takeEvery<TInitCallGeneric>(VIDEO_CONF.INIT_CALL, initCall);
	yield takeEvery<TCancelCallGeneric>(VIDEO_CONF.CANCEL_CALL, cancelCall);
	yield takeEvery<TAcceptCallGeneric>(VIDEO_CONF.ACCEPT_CALL, acceptCall);

	// 监听 CallKit 事件（仅 iOS）
	yield spawn(listenToCallKitEvents);
}
