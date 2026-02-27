//
//  RCCallKitManager.swift
//  RocketChatRN
//
//  Created by 筑源 on 2026-02-27.
//  CallKit 原生模块 - 处理系统级来电界面
//

import CallKit
import React

@objc(RCCallKitManager)
class RCCallKitManager: NSObject, CXProviderDelegate {

    // MARK: - Properties

    private var provider: CXProvider?
    private var callController: CXCallController?
    private var activeCallUUID: UUID?

    // React Native 事件发送器
    private var eventEmitter: RCTDeviceEventEmitter?

    // MARK: - React Native Bridge

    @objc static func requiresMainQueueSetup() -> Bool {
        return true
    }

    override init() {
        super.init()
        setupProvider()
        setupCallController()
    }

    // MARK: - Public Methods

    /// 配置 CallKit Provider
    @objc func configure(_ resolve: @escaping RCTPromiseResolveBlock,
                         reject: @escaping RCTPromiseRejectBlock) {
        setupProvider()
        setupCallController()
        resolve(true)
    }

    /// 报告来电（接收方）
    /// - Parameters:
    ///   - callId: 通话唯一标识
    ///   - callerName: 来电者名称
    ///   - callerId: 来电者 ID
    @objc func reportIncomingCall(_ callId: String,
                                  callerName: String,
                                  callerId: String,
                                  resolve: @escaping RCTPromiseResolveBlock,
                                  reject: @escaping RCTPromiseRejectBlock) {
        guard let provider = provider else {
            reject("PROVIDER_NOT_CONFIGURED", "CXProvider not configured", nil)
            return
        }

        // 使用 callId 作为 UUID（如果格式正确），否则生成新 UUID
        let uuid = UUID(uuidString: callId) ?? UUID()
        activeCallUUID = uuid

        let update = CXCallUpdate()
        update.remoteHandle = CXHandle(type: .generic, value: callerId)
        update.localizedCallerName = callerName
        update.hasVideo = true  // 支持视频通话

        provider.reportNewIncomingCall(with: uuid, update: update) { error in
            if let error = error {
                print("[RCCallKitManager] Failed to report incoming call: \(error)")
                reject("REPORT_INCOMING_CALL_FAILED", error.localizedDescription, error)
            } else {
                print("[RCCallKitManager] Incoming call reported: \(callId) from \(callerName)")
                resolve(true)
            }
        }
    }

    /// 报告去电（发起方）
    /// - Parameters:
    ///   - callId: 通话唯一标识
    ///   - calleeName: 被呼叫者名称
    ///   - calleeId: 被呼叫者 ID
    @objc func reportOutgoingCall(_ callId: String,
                                  calleeName: String,
                                  calleeId: String,
                                  resolve: @escaping RCTPromiseResolveBlock,
                                  reject: @escaping RCTPromiseRejectBlock) {
        guard let callController = callController else {
            reject("CALL_CONTROLLER_NOT_CONFIGURED", "CXCallController not configured", nil)
            return
        }

        let uuid = UUID(uuidString: callId) ?? UUID()
        activeCallUUID = uuid

        let handle = CXHandle(type: .generic, value: calleeId)
        let startCallAction = CXStartCallAction(call: uuid, handle: handle)
        startCallAction.isVideo = true

        let transaction = CXTransaction(action: startCallAction)

        callController.request(transaction) { error in
            if let error = error {
                print("[RCCallKitManager] Failed to report outgoing call: \(error)")
                reject("REPORT_OUTGOING_CALL_FAILED", error.localizedDescription, error)
            } else {
                print("[RCCallKitManager] Outgoing call reported: \(callId) to \(calleeName)")
                resolve(true)
            }
        }
    }

    /// 结束通话
    @objc func endCall(_ callId: String,
                       resolve: @escaping RCTPromiseResolveBlock,
                       reject: @escaping RCTPromiseRejectBlock) {
        guard let callController = callController,
              let provider = provider else {
            reject("CALL_CONTROLLER_NOT_CONFIGURED", "CXCallController or CXProvider not configured", nil)
            return
        }

        let uuid = UUID(uuidString: callId) ?? activeCallUUID ?? UUID()

        let endCallAction = CXEndCallAction(call: uuid)
        let transaction = CXTransaction(action: endCallAction)

        callController.request(transaction) { error in
            if let error = error {
                print("[RCCallKitManager] Failed to end call: \(error)")
                reject("END_CALL_FAILED", error.localizedDescription, error)
            } else {
                print("[RCCallKitManager] Call ended: \(callId)")
                self.activeCallUUID = nil
                resolve(true)
            }
        }
    }

    /// 配置音频会话（供 LiveKit 使用）
    @objc func configureAudioSession(_ resolve: @escaping RCTPromiseResolveBlock,
                                     reject: @escaping RCTPromiseRejectBlock) {
        do {
            let audioSession = AVAudioSession.sharedInstance()
            try audioSession.setCategory(.playAndRecord, mode: .videoChat, options: [.defaultToSpeaker, .allowBluetooth])
            try audioSession.setActive(true)
            resolve(true)
        } catch {
            print("[RCCallKitManager] Failed to configure audio session: \(error)")
            reject("AUDIO_SESSION_CONFIG_FAILED", error.localizedDescription, error)
        }
    }

    /// 设置 React Native 事件发送器
    @objc(setEventEmitter:)
    func setEventEmitter(emitter: RCTDeviceEventEmitter) {
        self.eventEmitter = emitter
    }

    // MARK: - Private Methods

    private func setupProvider() {
        let configuration = CXProviderConfiguration(localizedName: "Rocket.Chat")
        configuration.supportsVideo = true
        configuration.maximumCallGroups = 1
        configuration.maximumCallsPerCallGroup = 1
        configuration.supportedHandleTypes = [.generic, .phoneNumber]

        // 配置铃声（可选）
        if let ringtonePath = Bundle.main.path(forResource: "ringtone", ofType: "mp3") {
            configuration.ringtoneSound = ringtonePath
        }

        provider = CXProvider(configuration: configuration)
        provider?.setDelegate(self, queue: nil)
    }

    private func setupCallController() {
        callController = CXCallController()
    }

    private func sendEvent(_ eventName: String, body: [String: Any]) {
        eventEmitter?.sendEvent(withName: eventName, body: body)
    }

    // MARK: - CXProviderDelegate

    func providerDidReset(_ provider: CXProvider) {
        print("[RCCallKitManager] Provider did reset")
        activeCallUUID = nil
    }

    /// 用户接听通话
    func provider(_ provider: CXProvider, perform action: CXAnswerCallAction) {
        print("[RCCallKitManager] Call answered: \(action.callUUID.uuidString)")

        // 配置音频会话
        configureAudioSession { _ in } reject: { _ in }

        // 通知 React Native 层
        sendEvent("CallAnswered", ["callId": action.callUUID.uuidString])

        action.fulfill()
    }

    /// 用户结束通话
    func provider(_ provider: CXProvider, perform action: CXEndCallAction) {
        print("[RCCallKitManager] Call ended: \(action.callUUID.uuidString)")

        activeCallUUID = nil

        // 通知 React Native 层
        sendEvent("CallEnded", ["callId": action.callUUID.uuidString])

        action.fulfill()
    }

    /// 用户静音通话
    func provider(_ provider: CXProvider, perform action: CXSetMutedCallAction) {
        print("[RCCallKitManager] Call muted: \(action.isMuted)")

        // 通知 React Native 层
        sendEvent("CallMuted", ["callId": action.callUUID.uuidString, "muted": action.isMuted])

        action.fulfill()
    }

    /// 开始通话
    func provider(_ provider: CXProvider, perform action: CXStartCallAction) {
        print("[RCCallKitManager] Call started: \(action.callUUID.uuidString)")

        activeCallUUID = action.callUUID

        // 通知 React Native 层
        sendEvent("CallStarted", ["callId": action.callUUID.uuidString])

        action.fulfill()
    }
}
