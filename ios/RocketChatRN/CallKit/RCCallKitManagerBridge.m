//
//  RCCallKitManagerBridge.m
//  RocketChatRN
//
//  Created by 筑源 on 2026-02-27.
//  React Native Bridge for RCCallKitManager
//

#import <React/RCTBridgeModule.h>

@interface RCT_EXTERN_MODULE(RCCallKitManager, NSObject)

RCT_EXTERN_METHOD(configure:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(reportIncomingCall:(NSString *)callId
                  callerName:(NSString *)callerName
                  callerId:(NSString *)callerId
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(reportOutgoingCall:(NSString *)callId
                  calleeName:(NSString *)calleeName
                  calleeId:(NSString *)calleeId
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(endCall:(NSString *)callId
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(configureAudioSession:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(setEventEmitter:(RCTDeviceEventEmitter *)emitter)

@end
