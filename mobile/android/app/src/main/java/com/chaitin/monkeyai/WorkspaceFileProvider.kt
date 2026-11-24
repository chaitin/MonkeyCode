package com.chaitin.monkeyai

import androidx.core.content.FileProvider

/**
 * 「打开」工作区文件专用的 FileProvider。
 *
 * 为什么必须单独一个类：Android 按**组件名**注册 ContentProvider。同一个
 * application 里如果多次声明 `androidx.core.content.FileProvider`（本仓库里
 * appupdates / crashlogs 已经各声明过一次），PackageManager 只会保留第一个，
 * 后声明的 authorities 全部落到第一个的 <paths> 上。
 *
 * 症状：chooser 解析 content:// 去查文件名时抛
 * `The authority com.chaitin.monkeyai.workspacefiles does not match the one of
 * the contentProvider: com.chaitin.monkeyai.appupdates`，Flyme 的
 * ChooserActivity 又是在 onCreate 里查的，于是外部应用一启动就闪退。
 *
 * 用独立子类后每个 authority 才真正对应自己的 <paths>。
 */
class WorkspaceFileProvider : FileProvider()
