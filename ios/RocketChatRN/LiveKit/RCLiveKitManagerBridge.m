//
//  RCLiveKitManagerBridge.m
//  RocketChatRN
//
//  Created by 筑源 on 2026-02-27.
//  React Native Bridge for RCLiveKitManager
//

#import <React/RCTBridgeModule.h>

@interface RCT_EXTERN_MODULE(RCLiveKitManager, NSObject)

RCT_EXTERN_METHOD(connectToRoom:(NSString *)url
                  token:(NSString *)token
                  roomId:(NSString *)roomId
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(disconnect:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(toggleMute:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(toggleCamera:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(getConnectionStatus:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(setEventEmitter:(RCTDeviceEventEmitter *)emitter)

@end
